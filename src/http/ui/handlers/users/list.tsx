// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import { AppConfigService } from "#src/config.ts";
import type {
	DatabaseError,
	DavError,
	InternalError,
} from "#src/domain/errors.ts";
import type { PrincipalId } from "#src/domain/ids.ts";
import { USERS_VIRTUAL_RESOURCE_ID } from "#src/domain/virtual-resources.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { requireAuthenticated } from "#src/http/ui/helpers/auth-guard.ts";
import { buildNavContext } from "#src/http/ui/helpers/nav-context.ts";
import { buildSharePanelData } from "#src/http/ui/helpers/share-panel.ts";
import { UsersListPage } from "#src/http/ui/view/pages/users.tsx";
import { renderPage } from "#src/http/ui/view/shell/render.tsx";
import { AclService } from "#src/services/acl/index.ts";
import type { PrincipalService } from "#src/services/principal/index.ts";
import { UserService } from "#src/services/user/index.ts";

// ---------------------------------------------------------------------------
// GET /ui/users
// ---------------------------------------------------------------------------

export const usersListHandler = (
	_req: Request,
	ctx: HttpRequestContext,
): Effect.Effect<
	Response,
	DavError | DatabaseError | InternalError,
	AclService | AppConfigService | PrincipalService | UserService
> =>
	Effect.gen(function* () {
		const principal = yield* requireAuthenticated(ctx.auth);
		const config = yield* AppConfigService;
		const acl = yield* AclService;
		const userService = yield* UserService;

		// ACL: caller must have DAV:read on the users virtual resource
		yield* acl.check(
			principal.principalId,
			USERS_VIRTUAL_RESOURCE_ID,
			"virtual",
			"DAV:read",
		);

		const users = yield* userService.list();
		const nav = yield* buildNavContext(
			principal,
			ctx.url.pathname,
			config.auth.basicAuthEnabled,
		);

		// Batch-check per-user permissions for the current caller
		const userPrincipalIds = users.map((u) => u.principal.id as PrincipalId);
		const privMap = yield* acl.batchCurrentUserPrivileges(
			principal.principalId,
			userPrincipalIds,
			"principal",
		);

		// Virtual resource grants apply to all users in the collection
		const usersVirtualPrivs = yield* acl.currentUserPrivileges(
			principal.principalId,
			USERS_VIRTUAL_RESOURCE_ID,
			"virtual",
		);
		const canCreateUser = usersVirtualPrivs.includes("DAV:bind");
		const hasVirtualWrite = usersVirtualPrivs.includes("DAV:write-properties");

		const rows = users.map((u) => {
			const privs = privMap.get(u.principal.id as PrincipalId) ?? [];
			return {
				id: u.principal.id,
				displayName: u.principal.displayName ?? "",
				slug: u.principal.slug,
				email: u.user.email,
				canEdit: hasVirtualWrite || privs.includes("DAV:write-properties"),
			};
		});

		const sharePanel = yield* buildSharePanelData(
			principal.principalId,
			USERS_VIRTUAL_RESOURCE_ID,
			"virtual",
		).pipe(Effect.map(Option.getOrUndefined));

		return yield* renderPage(
			<UsersListPage
				users={rows}
				canCreateUser={canCreateUser}
				sharePanel={sharePanel}
			/>,
			{ headers: ctx.headers, title: "Users", nav },
		);
	});
