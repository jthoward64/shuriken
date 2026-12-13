// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// POST push-register (draft section 3.1).
//
// Registration is a POST to the resource being subscribed, so it shares the
// verb with the RFC 6638 outbox free-busy request. The two are told apart by
// Content-Type: the draft mandates `application/xml` here, while an outbox
// POST carries `text/calendar`.
// ---------------------------------------------------------------------------

import { Effect, Option } from "effect";
import { toHttpDate } from "#src/data/http-date.ts";
import {
	type DatabaseError,
	type DavError,
	davError,
	forbidden,
	unauthorized,
	type XmlParseError,
} from "#src/domain/errors.ts";
import type { ResolvedDavPath } from "#src/domain/types/path.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { normalizeClarkNames } from "#src/http/dav/xml/clark.ts";
import { parseXml, readXmlBody } from "#src/http/dav/xml/parser.ts";
import { HTTP_FORBIDDEN, HTTP_NO_CONTENT } from "#src/http/status.ts";
import { traced } from "#src/observability/traced.ts";
import { AclService } from "#src/services/acl/index.ts";
import { CollectionService } from "#src/services/collection/index.ts";
import {
	type PushRegisterRejected,
	parsePushRegister,
	pushRegisterElement,
} from "#src/services/push/register.ts";
import type { PushResource } from "#src/services/push/resource.ts";
import { PushService } from "#src/services/push/service.ts";

const XML_CONTENT_TYPES = ["application/xml", "text/xml"];

/**
 * Section 3.1.3 answers every rejected registration with 403 and a
 * precondition element naming why.
 */
const asDavError = (rejected: PushRegisterRejected): DavError =>
	davError(HTTP_FORBIDDEN, rejected.precondition, rejected.detail);

/** Draft section 3.1: a push-register body is posted as XML */
export const isPushRegisterPost = (ctx: HttpRequestContext): boolean => {
	const contentType = (ctx.headers.get("Content-Type") ?? "").toLowerCase();
	return XML_CONTENT_TYPES.some((type) => contentType.startsWith(type));
};

/**
 * The push resource a path addresses, absent for one that is not push-capable
 * (an object resource, the principal collection, the root).
 */
const pushResourceFor = traced("dav.push.resolveResource")(function* (
	path: ResolvedDavPath,
) {
	if (path.kind === "principal") {
		return Option.some<PushResource>({
			kind: "principal",
			id: path.principalId,
		});
	}
	if (path.kind === "collectionHome") {
		return Option.some<PushResource>({
			kind: "home",
			id: path.principalId,
			namespace: path.namespace,
		});
	}
	if (path.kind !== "collection") {
		return Option.none<PushResource>();
	}
	// The collection's type decides which triggers it supports, so it has to be
	// loaded rather than inferred from the URL namespace
	const collections = yield* CollectionService;
	const row = yield* collections.findById(path.collectionId);
	return Option.some<PushResource>({
		kind: "collection",
		id: path.collectionId,
		collectionType: row.collectionType,
	});
});

export const pushRegisterHandler = (
	path: ResolvedDavPath,
	ctx: HttpRequestContext,
	req: Request,
): Effect.Effect<
	Response,
	DavError | DatabaseError | XmlParseError,
	PushService | AclService | CollectionService
> =>
	Effect.gen(function* () {
		if (ctx.auth._tag !== "Authenticated") {
			return yield* unauthorized();
		}
		const principal = ctx.auth.principal;

		const resource = yield* pushResourceFor(path);
		if (Option.isNone(resource)) {
			return yield* forbidden(
				"PUSH:push-not-available",
				"this resource does not support WebDAV-Push",
			);
		}

		// Subscribing reveals when a resource changes, which is knowledge the
		// caller only gets to have if it can read the resource in the first place
		// A collection home has no ACL row of its own, so like PROPFIND it is
		// authorized against the owning principal
		const target = resource.value;
		const acl = yield* AclService;
		yield* acl.check(
			principal.principalId,
			target.id,
			target.kind === "collection" ? "collection" : "principal",
			"DAV:read",
		);

		const body = yield* readXmlBody(req);
		const registerElement = yield* parseXml(body).pipe(
			Effect.map(normalizeClarkNames),
			Effect.map(pushRegisterElement),
		);
		if (Option.isNone(registerElement)) {
			return yield* forbidden(
				"PUSH:invalid-subscription",
				"the body is not a push-register document",
			);
		}

		const parsed = yield* parsePushRegister(registerElement.value).pipe(
			Effect.catchTag("PushRegisterRejected", (rejected) =>
				Effect.fail(asDavError(rejected)),
			),
		);

		const push = yield* PushService;
		const registration = yield* push
			.register(target, principal.principalId, parsed)
			.pipe(
				Effect.catchTag("PushRegisterRejected", (rejected) =>
					Effect.fail(asDavError(rejected)),
				),
			);

		// Section 3.1.3: 204 when the server returns no transport-specific
		// details, with an absolute registration URL in Location and the actual
		// expiry - which may be shorter than requested - in Expires.
		return new Response(null, {
			status: HTTP_NO_CONTENT,
			headers: {
				Location: `${ctx.davRoot}/push-subscriptions/${registration.subscription.id}`,
				Expires: toHttpDate(registration.expiresAt),
			},
		});
	});
