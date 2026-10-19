// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Effect, Option } from "effect";
import { Temporal } from "temporal-polyfill";
import { AppConfigService } from "#src/config.ts";
import {
	type DatabaseError,
	type DavError,
	type InternalError,
	notFound,
} from "#src/domain/errors.ts";
import { CollectionId, EntityId, type InstanceId } from "#src/domain/ids.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import {
	collectionZone,
	eventAccessOf,
} from "#src/http/ui/api/calendar/collect-events.ts";
import { requireAuthenticated } from "#src/http/ui/helpers/auth-guard.ts";
import { isHtmxRequest } from "#src/http/ui/helpers/htmx.ts";
import { itemCalendarOf } from "#src/http/ui/helpers/item-calendar.ts";
import { taskDetailOf, viewedItem } from "#src/http/ui/helpers/item-detail.ts";
import { buildNavContext } from "#src/http/ui/helpers/nav-context.ts";
import { taskUrls } from "#src/http/ui/routes/item-urls.ts";
import { TaskDetailPane } from "#src/http/ui/view/pages/tasks/detail.tsx";
import { renderFragment, renderPage } from "#src/http/ui/view/shell/render.tsx";
import { AclService } from "#src/services/acl/service.ts";
import type { CollectionRepository } from "#src/services/collection/repository.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { InstanceService } from "#src/services/instance/index.ts";

// ---------------------------------------------------------------------------
// GET /ui/tasks/:instanceId/preview
//
// Read-only view of a task: the detail pane fragment for an HTMX request,
// else the standalone detail page (the no-JS path).
// ---------------------------------------------------------------------------

export const taskPreviewHandler = (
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

		// findById first so a missing task is a 404, not an empty-ACL 403
		const instance = yield* instanceSvc.findById(instanceId);
		yield* acl.check(principal.principalId, instanceId, "instance", "DAV:read");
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
		const zone = yield* collectionZone(collectionId);
		const item = Option.flatMap(tree, (root) =>
			viewedItem(root, "VTODO", Option.none(), zone),
		);
		if (Option.isNone(item)) {
			return yield* Effect.fail(notFound("Task not found"));
		}
		const detail = taskDetailOf(item.value, Temporal.Now.instant(), zone);
		const calendar = yield* itemCalendarOf(collectionId);
		const editHref = access.writable
			? Option.some(taskUrls(instanceId).edit)
			: Option.none();
		const backHref = `/ui/tasks?calendar=${collectionId}`;

		if (isHtmxRequest(ctx.headers)) {
			return yield* renderFragment(
				<TaskDetailPane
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
		return yield* renderPage(
			<div class="card card-pad mx-auto max-w-2xl">
				<TaskDetailPane
					detail={detail}
					calendar={calendar}
					editHref={editHref}
					backHref={backHref}
					standalone
				/>
			</div>,
			{ headers: ctx.headers, title: detail.title || "Task", nav },
		);
	});
