// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect } from "effect";
import type { AppConfigService } from "#src/config.ts";
import type { DatabaseClient } from "#src/db/client.ts";
import {
	type DatabaseError,
	type DavError,
	forbidden,
	methodNotAllowed,
	notFound,
	preconditionFailed,
	unauthorized,
} from "#src/domain/errors.ts";
import type { PrincipalId } from "#src/domain/ids.ts";
import type { ResolvedDavPath } from "#src/domain/types/path.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { suppressesReply } from "#src/http/dav/schedule-reply.ts";
import { HTTP_NO_CONTENT } from "#src/http/status.ts";
import { traced } from "#src/observability/traced.ts";
import { AclService } from "#src/services/acl/index.ts";
import {
	type CollectionRepository,
	CollectionService,
} from "#src/services/collection/index.ts";
import { isReadOnlyCollection } from "#src/services/collection/read-only-guard.ts";
import { removeCollection } from "#src/services/collection/remove.ts";
import type { ComponentRepository } from "#src/services/component/index.ts";
import type { EntityRepository } from "#src/services/entity/index.ts";
import type { ExternalCalendarRepository } from "#src/services/external-calendar/repository.ts";
import {
	type InstanceRepository,
	InstanceService,
} from "#src/services/instance/index.ts";
import { ObjectWriter } from "#src/services/object-writer/service.ts";
import { PushService } from "#src/services/push/service.ts";

// ---------------------------------------------------------------------------
// DELETE handler — RFC 4918 §9.6
// ---------------------------------------------------------------------------

/** Handles DELETE for CalDAV/CardDAV instances and collections. */
/**
 * Draft section 3.3: DELETE on a registration URL unsubscribes, answering 204
 * when the registration existed and 404 when it did not. Ownership is part of
 * the lookup, so another user's registration URL is simply absent rather than
 * forbidden (section 7.1).
 */
const deletePushRegistration = traced("dav.delete.pushRegistration")(function* (
	path: Extract<ResolvedDavPath, { kind: "pushSubscription" }>,
	actingPrincipalId: PrincipalId,
) {
	const push = yield* PushService;
	const removed = yield* push.unregister(
		path.subscriptionId,
		actingPrincipalId,
	);
	return removed
		? new Response(null, { status: HTTP_NO_CONTENT })
		: yield* notFound("No such push registration");
});

export const deleteHandler = (
	path: ResolvedDavPath,
	ctx: HttpRequestContext,
): Effect.Effect<
	Response,
	DavError | DatabaseError,
	| InstanceService
	| InstanceRepository
	| CollectionService
	| CollectionRepository
	| EntityRepository
	| ComponentRepository
	| AclService
	| ExternalCalendarRepository
	| ObjectWriter
	| PushService
	| DatabaseClient
	| AppConfigService
> =>
	Effect.gen(function* () {
		// Auth gate first — anonymous probes must not learn resource shapes
		// from 404/405 responses.
		if (ctx.auth._tag !== "Authenticated") {
			return yield* unauthorized();
		}
		const principal = ctx.auth.principal;

		if (path.kind === "pushSubscription") {
			return yield* deletePushRegistration(path, principal.principalId);
		}

		// new-instance/new-collection → resource does not exist (404).
		// Principal/root/well-known kinds do not support DELETE → 405.
		if (path.kind === "new-instance" || path.kind === "new-collection") {
			return yield* notFound("Resource not found");
		}
		if (path.kind !== "instance" && path.kind !== "collection") {
			return yield* methodNotAllowed();
		}

		// External-subscription members are read-only. DELETE on the
		// subscribed collection itself IS allowed (it's how a user
		// unsubscribes) — only block instance-level deletes.
		if (
			path.kind === "instance" &&
			(yield* isReadOnlyCollection(path.collectionId))
		) {
			return yield* forbidden("DAV:need-privileges");
		}
		return path.kind === "instance"
			? yield* deleteInstanceResource(path, ctx, principal.principalId)
			: yield* deleteCollectionResource(path, principal.principalId);
	});

// ---------------------------------------------------------------------------
// Instance DELETE
// ---------------------------------------------------------------------------

const deleteInstanceResource = traced("dav.delete.instance")(function* (
	path: Extract<ResolvedDavPath, { kind: "instance" }>,
	ctx: HttpRequestContext,
	principalId: PrincipalId,
) {
	const instance = yield* (yield* InstanceService).findById(path.instanceId);

	// RFC 7232 §3.1: If-Match must match the current ETag
	const ifMatch = ctx.headers.get("If-Match");
	if (ifMatch !== null && ifMatch !== "*" && ifMatch !== instance.etag) {
		return yield* preconditionFailed();
	}

	yield* (yield* ObjectWriter).remove({
		actingPrincipalId: principalId,
		instance,
		suppressReply: suppressesReply(ctx.headers),
	});
	return new Response(null, { status: HTTP_NO_CONTENT });
});

// ---------------------------------------------------------------------------
// Collection DELETE
// ---------------------------------------------------------------------------

const deleteCollectionResource = traced("dav.delete.collection")(function* (
	path: Extract<ResolvedDavPath, { kind: "collection" }>,
	principalId: PrincipalId,
) {
	// ACL: unbind from the owner principal's namespace
	const acl = yield* AclService;
	yield* acl.check(principalId, path.principalId, "principal", "DAV:unbind");
	const collection = yield* (yield* CollectionService).findById(
		path.collectionId,
	);
	yield* removeCollection(collection);
	return new Response(null, { status: HTTP_NO_CONTENT });
});
