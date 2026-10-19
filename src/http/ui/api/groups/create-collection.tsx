// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Result } from "effect";
import {
	type ConflictError,
	type DatabaseError,
	type DavError,
	InternalError,
} from "#src/domain/errors.ts";
import type { PrincipalId } from "#src/domain/ids.ts";
import { GROUPS_VIRTUAL_RESOURCE_ID } from "#src/domain/virtual-resources.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { requireAuthenticated } from "#src/http/ui/helpers/auth-guard.ts";
import {
	type FormValidationError,
	parseOptionalDisplayName,
	parseSlug,
	validationErrorToContext,
} from "#src/http/ui/helpers/form.ts";
import { isHtmxRequest } from "#src/http/ui/helpers/htmx.ts";
import { FormErrors } from "#src/http/ui/view/components/form/form.tsx";
import { renderFragment } from "#src/http/ui/view/shell/render.tsx";

import { AclService } from "#src/services/acl/index.ts";
import { CollectionService } from "#src/services/collection/index.ts";
import type { CollectionType } from "#src/services/collection/repository.ts";
import { GroupService } from "#src/services/group/index.ts";

// ---------------------------------------------------------------------------
// POST /ui/api/groups/:principalId/collections/create
// ---------------------------------------------------------------------------

const SUPPORTED_COMPONENTS: Record<string, Array<string>> = {
	calendar: ["VEVENT", "VTODO", "VJOURNAL"],
	addressbook: ["VCARD"],
};

export const groupsCollectionsCreateHandler = (
	req: Request,
	ctx: HttpRequestContext,
	principalId: PrincipalId,
): Effect.Effect<
	Response,
	DavError | DatabaseError | InternalError | ConflictError,
	AclService | CollectionService | GroupService
> =>
	Effect.gen(function* () {
		const principal = yield* requireAuthenticated(ctx.auth);
		const acl = yield* AclService;
		const groupService = yield* GroupService;
		const collectionService = yield* CollectionService;

		yield* groupService.findByPrincipalId(principalId);

		yield* acl.check(
			principal.principalId,
			GROUPS_VIRTUAL_RESOURCE_ID,
			"virtual",
			"DAV:bind",
		);

		const form = yield* Effect.tryPromise({
			try: () => req.formData(),
			catch: (e) => new InternalError({ cause: e }),
		});

		const collectionTypeRaw = form.get("collectionType")?.toString();
		if (
			collectionTypeRaw !== "calendar" &&
			collectionTypeRaw !== "addressbook"
		) {
			return yield* renderFragment(
				<FormErrors
					errors={{
						collectionType: "Collection type must be calendar or addressbook",
					}}
				/>,
			);
		}
		const collectionType: CollectionType = collectionTypeRaw;

		const parseResult = yield* Effect.all({
			slug: parseSlug(form.get("slug")?.toString()),
			displayName: parseOptionalDisplayName(
				form.get("displayName")?.toString(),
			),
		}).pipe(Effect.result);

		if (Result.isFailure(parseResult)) {
			return yield* renderFragment(
				<FormErrors
					errors={validationErrorToContext(
						parseResult.failure as FormValidationError,
					)}
				/>,
			);
		}
		const parsed = parseResult.success;

		const newCollection = yield* collectionService.create({
			ownerPrincipalId: principalId,
			collectionType,
			slug: parsed.slug,
			displayName: parsed.displayName,
			supportedComponents: SUPPORTED_COMPONENTS[collectionType],
		});

		const redirectTo = `/ui/collections/${newCollection.id}`;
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
