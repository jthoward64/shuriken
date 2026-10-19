// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import { AppConfigService } from "#src/config.ts";
import type {
	DatabaseError,
	DavError,
	InternalError,
} from "#src/domain/errors.ts";
import { notFound } from "#src/domain/errors.ts";
import { CollectionId, EntityId, type InstanceId } from "#src/domain/ids.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { requireAuthenticated } from "#src/http/ui/helpers/auth-guard.ts";
import { isHtmxRequest } from "#src/http/ui/helpers/htmx.ts";
import { buildNavContext } from "#src/http/ui/helpers/nav-context.ts";
import { resolveRelations } from "#src/http/ui/helpers/resolve-relations.ts";
import { ContactHoverCard } from "#src/http/ui/view/pages/contacts/hover-card.tsx";
import { ContactPreviewPane } from "#src/http/ui/view/pages/contacts/preview-pane.tsx";
import { contactsExtraHead } from "#src/http/ui/view/pages/contacts/shared.tsx";
import { CONTACTS_ASSETS } from "#src/http/ui/view/shell/assets.tsx";
import { renderFragment, renderPage } from "#src/http/ui/view/shell/render.tsx";
import type { AclService } from "#src/services/acl/service.ts";
import { parseVcardToForm } from "#src/services/card-edit/parse-vcard.ts";
import type { CardIndexRepository } from "#src/services/card-index/repository.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { InstanceService } from "#src/services/instance/index.ts";

// ---------------------------------------------------------------------------
// GET /ui/contacts/:instanceId/preview[?variant=hover]
//
// Read-only preview of a contact, rendered three ways:
//   - ?variant=hover  → the compact hover card fragment (hover on a row).
//   - HTMX request     → the full preview-pane fragment (into the shared detail pane).
//   - navigation       → the full standalone preview page (the no-JS new-tab
//                        fallback for the row's main click target).
// Reuses the same fetch chain as contactsEditHandler.
// ---------------------------------------------------------------------------

export const contactsPreviewHandler = (
	_req: Request,
	ctx: HttpRequestContext,
	instanceId: InstanceId,
): Effect.Effect<
	Response,
	DavError | DatabaseError | InternalError,
	| AclService
	| AppConfigService
	| CardIndexRepository
	| ComponentRepository
	| InstanceService
> =>
	Effect.gen(function* () {
		const principal = yield* requireAuthenticated(ctx.auth);
		const instanceSvc = yield* InstanceService;
		const componentRepo = yield* ComponentRepository;

		const instance = yield* instanceSvc.findById(instanceId);
		const tree = yield* componentRepo.loadTree(
			EntityId(instance.entityId),
			"vcard",
		);
		if (Option.isNone(tree)) {
			return yield* Effect.fail(notFound("Contact not found"));
		}
		const form = parseVcardToForm(tree.value);

		// Hover card: the compact summary shown on mouse-over. It shows no
		// relations, so it skips the resolution query.
		if (ctx.url.searchParams.get("variant") === "hover") {
			return yield* renderFragment(
				<ContactHoverCard
					form={form}
					instanceId={instanceId}
					editHref={`/ui/contacts/${instanceId}`}
				/>,
			);
		}

		const relations = yield* resolveRelations(
			form.relations,
			CollectionId(instance.collectionId),
		);

		// Pane fragment: swapped into the desktop split column / mobile slide-over.
		if (isHtmxRequest(ctx.headers)) {
			return yield* renderFragment(
				<ContactPreviewPane
					form={form}
					instanceId={instanceId}
					relations={relations}
				/>,
			);
		}

		// Full standalone page: the no-JS "open preview in a new tab" fallback.
		const config = yield* AppConfigService;
		const nav = yield* buildNavContext(
			principal,
			ctx.url.pathname,
			config.auth.basicAuthEnabled,
		);
		return yield* renderPage(
			<ContactPreviewPane
				form={form}
				instanceId={instanceId}
				relations={relations}
				standalone
			/>,
			{
				headers: ctx.headers,
				title: form.fn || "Contact",
				nav,
				extraHead: contactsExtraHead,
				preload: CONTACTS_ASSETS,
			},
		);
	});
