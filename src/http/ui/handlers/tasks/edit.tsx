// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import { AppConfigService } from "#src/config.ts";
import { editTargetOf } from "#src/data/icalendar/series.ts";
import {
	type DatabaseError,
	type DavError,
	type InternalError,
	notFound,
} from "#src/domain/errors.ts";
import { EntityId, type InstanceId } from "#src/domain/ids.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { requireAuthenticated } from "#src/http/ui/helpers/auth-guard.ts";
import { isHtmxRequest } from "#src/http/ui/helpers/htmx.ts";
import { buildNavContext } from "#src/http/ui/helpers/nav-context.ts";
import { uneditableRuleNote } from "#src/http/ui/helpers/when-format.ts";
import { taskUrls } from "#src/http/ui/routes/item-urls.ts";
import { TaskFormPage } from "#src/http/ui/view/pages/tasks/form.tsx";
import { TaskEditPopoverForm } from "#src/http/ui/view/pages/tasks/task-popovers.tsx";
import {
	AssetTags,
	ITEM_FORM_ASSETS,
} from "#src/http/ui/view/shell/assets.tsx";
import { renderFragment, renderPage } from "#src/http/ui/view/shell/render.tsx";
import { AclService } from "#src/services/acl/service.ts";
import { ruleValueOf } from "#src/services/cal-edit/ical-form.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { InstanceService } from "#src/services/instance/index.ts";
import { parseVtodoToForm } from "#src/services/task-edit/parse-vtodo.ts";

// ---------------------------------------------------------------------------
// GET /ui/tasks/:instanceId
// ---------------------------------------------------------------------------

export const taskEditHandler = (
	_req: Request,
	ctx: HttpRequestContext,
	instanceId: InstanceId,
): Effect.Effect<
	Response,
	DavError | DatabaseError | InternalError,
	AclService | AppConfigService | ComponentRepository | InstanceService
> =>
	Effect.gen(function* () {
		const principal = yield* requireAuthenticated(ctx.auth);
		const config = yield* AppConfigService;
		const instanceSvc = yield* InstanceService;
		const componentRepo = yield* ComponentRepository;

		const acl = yield* AclService;

		// findById first so a missing task is a 404, not an empty-ACL 403
		const instance = yield* instanceSvc.findById(instanceId);
		yield* acl.check(principal.principalId, instanceId, "instance", "DAV:read");
		const tree = yield* componentRepo.loadTree(
			EntityId(instance.entityId),
			"icalendar",
		);
		if (Option.isNone(tree)) {
			return yield* Effect.fail(notFound("Task not found"));
		}
		const vtodo = Option.getOrUndefined(editTargetOf(tree.value, "VTODO"));
		if (!vtodo) {
			return yield* Effect.fail(notFound("Task not found"));
		}
		const form = parseVtodoToForm(vtodo);
		const ruleNote = Option.getOrUndefined(
			Option.flatMap(ruleValueOf(vtodo), uneditableRuleNote),
		);
		const title = form.summary || "Task";
		const urls = taskUrls(instanceId);
		const action = urls.update;
		const deleteAction = urls.delete;

		// HTMX (the tasks page loading its edit dialog) gets the form fragment; a navigation gets the standalone page
		if (isHtmxRequest(ctx.headers)) {
			return yield* renderFragment(
				<TaskEditPopoverForm
					title={title}
					form={form}
					action={action}
					deleteAction={deleteAction}
					ruleNote={ruleNote}
				/>,
			);
		}

		const nav = yield* buildNavContext(
			principal,
			ctx.url.pathname,
			config.auth.basicAuthEnabled,
		);
		return yield* renderPage(
			<TaskFormPage
				mode="edit"
				title={title}
				form={form}
				action={action}
				deleteAction={deleteAction}
				backHref={`/ui/tasks?calendar=${instance.collectionId}`}
				ruleNote={ruleNote}
			/>,
			{
				headers: ctx.headers,
				title,
				nav,
				extraHead: <AssetTags assets={ITEM_FORM_ASSETS} />,
				preload: ITEM_FORM_ASSETS,
			},
		);
	});
