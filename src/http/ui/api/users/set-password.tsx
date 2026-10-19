// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Redacted, Result } from "effect";
import {
	type DatabaseError,
	type DavError,
	InternalError,
} from "#src/domain/errors.ts";
import type { PrincipalId, UserId } from "#src/domain/ids.ts";
import { USERS_VIRTUAL_RESOURCE_ID } from "#src/domain/virtual-resources.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { requireAuthenticated } from "#src/http/ui/helpers/auth-guard.ts";
import {
	type FormValidationError,
	parsePassword,
	validationErrorToContext,
} from "#src/http/ui/helpers/form.ts";
import { isHtmxRequest } from "#src/http/ui/helpers/htmx.ts";
import { FormErrors } from "#src/http/ui/view/components/form/form.tsx";
import { renderFragment } from "#src/http/ui/view/shell/render.tsx";

import { AclService } from "#src/services/acl/index.ts";
import { PrincipalService } from "#src/services/principal/index.ts";
import { UserService } from "#src/services/user/index.ts";

// ---------------------------------------------------------------------------
// POST /ui/api/users/:principalId/set-password
// ---------------------------------------------------------------------------

export const usersSetPasswordHandler = (
	req: Request,
	ctx: HttpRequestContext,
	principalId: PrincipalId,
): Effect.Effect<
	Response,
	DavError | DatabaseError | InternalError,
	AclService | PrincipalService | UserService
> =>
	Effect.gen(function* () {
		const principal = yield* requireAuthenticated(ctx.auth);
		const acl = yield* AclService;
		const principalService = yield* PrincipalService;
		const userService = yield* UserService;

		const { user } = yield* principalService.findById(principalId);
		const isSelf = user.id === principal.userId;

		// OIDC-managed accounts have no local password — they connect DAV clients
		// with app passwords. Refuse to set one even if this endpoint is reached
		// directly (the UI hides the form for these users).
		const authSources = yield* userService.listAuthSources(user.id as UserId);
		if (authSources.includes("oidc")) {
			return new Response(
				"Password management is not available for SSO accounts.",
				{ status: 403 },
			);
		}

		if (!isSelf) {
			const usersVirtualPrivs = yield* acl.currentUserPrivileges(
				principal.principalId,
				USERS_VIRTUAL_RESOURCE_ID,
				"virtual",
			);
			if (!usersVirtualPrivs.includes("DAV:write-properties")) {
				yield* acl.check(
					principal.principalId,
					principalId,
					"principal",
					"DAV:write-properties",
				);
			}
		}

		const form = yield* Effect.tryPromise({
			try: () => req.formData(),
			catch: (e) => new InternalError({ cause: e }),
		});

		const passwordResult = yield* parsePassword(
			form.get("newPassword")?.toString(),
		).pipe(Effect.result);

		if (Result.isFailure(passwordResult)) {
			return yield* renderFragment(
				<FormErrors
					errors={validationErrorToContext(
						passwordResult.failure as FormValidationError,
					)}
				/>,
			);
		}
		const newPassword = passwordResult.success;

		yield* userService.setCredential(user.id as UserId, {
			source: "local",
			authId: user.email,
			password: Redacted.make(newPassword),
		});

		const redirectTo = isSelf ? "/ui/profile" : `/ui/users/${principalId}`;
		if (isHtmxRequest(ctx.headers)) {
			return new Response(null, {
				status: 200,
				headers: { "HX-Redirect": redirectTo },
			});
		}
		return new Response(null, {
			status: 303,
			headers: { Location: redirectTo },
		});
	});
