// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import { AppConfigService } from "#src/config.ts";
import { recurrenceKeyFrom } from "#src/data/icalendar/occurrences.ts";
import type {
	DatabaseError,
	DavError,
	InternalError,
} from "#src/domain/errors.ts";
import { notFound } from "#src/domain/errors.ts";
import { CollectionId, EntityId, type InstanceId } from "#src/domain/ids.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { collectionZone } from "#src/http/ui/api/calendar/collect-events.ts";
import { requireAuthenticated } from "#src/http/ui/helpers/auth-guard.ts";
import { isHtmxRequest } from "#src/http/ui/helpers/htmx.ts";
import { itemCalendarOf } from "#src/http/ui/helpers/item-calendar.ts";
import {
	itemDetailOf,
	redactedDetail,
	viewedItem,
} from "#src/http/ui/helpers/item-detail.ts";
import { buildNavContext } from "#src/http/ui/helpers/nav-context.ts";
import { eventUrls } from "#src/http/ui/routes/item-urls.ts";
import { EventDetailPane } from "#src/http/ui/view/pages/calendar/event-detail.tsx";
import { EventHoverCard } from "#src/http/ui/view/pages/calendar/event-hover-card.tsx";
import { renderFragment, renderPage } from "#src/http/ui/view/shell/render.tsx";
import { AclService } from "#src/services/acl/service.ts";
import type { CollectionRepository } from "#src/services/collection/repository.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { InstanceService } from "#src/services/instance/index.ts";
import { eventAccessOf } from "../../api/calendar/collect-events.ts";

// ---------------------------------------------------------------------------
// GET /ui/calendar/events/:instanceId/preview[?recurrence=<key>][&variant=hover]
//
// Read-only view of an event, or of the one occurrence `recurrence` names:
//   - ?variant=hover -> the compact hover card fragment
//   - HTMX request   -> the detail pane fragment
//   - navigation     -> the standalone detail page (the no-JS path)
// Free-busy-only viewers see "Busy" and the time, nothing else.
// ---------------------------------------------------------------------------

export const eventPreviewHandler = (
	_req: Request,
	ctx: HttpRequestContext,
	instanceId: InstanceId,
): Effect.Effect<
	Response,
	DavError | DatabaseError | InternalError,
	| AclService
	| AppConfigService
	| CollectionRepository
	| ComponentRepository
	| InstanceService
> =>
	Effect.gen(function* () {
		const principal = yield* requireAuthenticated(ctx.auth);
		const instanceSvc = yield* InstanceService;
		const componentRepo = yield* ComponentRepository;
		const acl = yield* AclService;

		// findById first so a missing event is a 404, not an empty-ACL 403
		const instance = yield* instanceSvc.findById(instanceId);
		yield* acl.check(
			principal.principalId,
			instanceId,
			"instance",
			"CALDAV:read-free-busy",
		);
		const access = eventAccessOf(
			yield* acl.currentUserPrivileges(
				principal.principalId,
				instanceId,
				"instance",
			),
		);

		const collectionId = CollectionId(instance.collectionId);
		const tree = yield* componentRepo.loadTree(
			EntityId(instance.entityId),
			"icalendar",
		);
		const key = Option.flatMap(
			Option.fromNullishOr(ctx.url.searchParams.get("recurrence")),
			recurrenceKeyFrom,
		);
		const zone = yield* collectionZone(collectionId);
		const item = Option.flatMap(tree, (root) =>
			viewedItem(root, "VEVENT", key, zone),
		);
		if (Option.isNone(item)) {
			return yield* Effect.fail(notFound("Event not found"));
		}
		const full = itemDetailOf(item.value);
		const detail = access.readable ? full : redactedDetail(full);
		const urls = eventUrls(instanceId);
		const recurrence = Option.getOrNull(key);

		if (ctx.url.searchParams.get("variant") === "hover") {
			return yield* renderFragment(
				<EventHoverCard detail={detail} openHref={urls.preview(recurrence)} />,
			);
		}

		const calendar = yield* itemCalendarOf(collectionId);
		const editHref =
			access.readable && access.writable
				? Option.some(urls.edit)
				: Option.none();
		const backHref = `/ui/calendar?collection=${collectionId}`;
		if (isHtmxRequest(ctx.headers)) {
			return yield* renderFragment(
				<EventDetailPane
					detail={detail}
					calendar={calendar}
					editHref={editHref}
					backHref={backHref}
				/>,
			);
		}

		const config = yield* AppConfigService;
		const nav = yield* buildNavContext(
			principal,
			ctx.url.pathname,
			config.auth.basicAuthEnabled,
		);
		const title = detail.title || "Event";
		return yield* renderPage(
			<div class="card card-pad mx-auto max-w-2xl">
				<EventDetailPane
					detail={detail}
					calendar={calendar}
					editHref={editHref}
					backHref={backHref}
					standalone
				/>
			</div>,
			{ headers: ctx.headers, title, nav },
		);
	});
