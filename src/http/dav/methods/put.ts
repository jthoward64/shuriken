// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import { decodeICalendar } from "#src/data/icalendar/codec.ts";
import { decodeVCard } from "#src/data/vcard/codec.ts";
import { upgradeToV4 } from "#src/data/vcard/upgrade-v4.ts";
import type { EntityType } from "#src/db/drizzle/schema/index.ts";
import {
	type DatabaseError,
	type DavError,
	forbidden,
	methodNotAllowed,
	preconditionFailed,
	unauthorized,
	unsupportedMediaType,
} from "#src/domain/errors.ts";
import {
	isValidInstanceSlug,
	type ResolvedDavPath,
} from "#src/domain/types/path.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { suppressesReply } from "#src/http/dav/schedule-reply.ts";
import { HTTP_CREATED, HTTP_NO_CONTENT } from "#src/http/status.ts";
import { traced } from "#src/observability/traced.ts";
import { InstanceService } from "#src/services/instance/index.ts";
import type { InstanceRow } from "#src/services/instance/repository.ts";
import {
	type ObjectPutResult,
	ObjectWriter,
	type WriteTarget,
} from "#src/services/object-writer/service.ts";

// ---------------------------------------------------------------------------
// PUT handler — RFC 4918 §9.7, RFC 4791 §5.3.2, RFC 6352 §5.3.2
// ---------------------------------------------------------------------------

/** The media type a PUT body declares, and the entity kind it stores as */
interface PutContentType {
	readonly entityType: EntityType;
	readonly contentType: "text/calendar" | "text/vcard";
}

/**
 * Validate Content-Type against the collection namespace. RFC 4791 §5.3.2 and
 * RFC 6352 §5.3.2 each define their own precondition for a body the collection
 * cannot hold.
 */
const resolveContentType = (
	rawContentType: string,
	namespace: string,
): Effect.Effect<PutContentType, DavError> => {
	const baseContentType =
		rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
	if (baseContentType === "text/calendar") {
		return namespace === "card"
			? unsupportedMediaType("CARDDAV:supported-address-data")
			: Effect.succeed({
					entityType: "icalendar" as const,
					contentType: "text/calendar" as const,
				});
	}
	if (baseContentType === "text/vcard") {
		return namespace === "cal"
			? unsupportedMediaType("CALDAV:supported-calendar-data")
			: Effect.succeed({
					entityType: "vcard" as const,
					contentType: "text/vcard" as const,
				});
	}
	return unsupportedMediaType(
		namespace === "card"
			? "CARDDAV:supported-address-data"
			: "CALDAV:supported-calendar-data",
	);
};

/**
 * RFC 7232 §6 preconditions, evaluated before the body is read so a large body
 * is not parsed only to be rejected for an ETag mismatch.
 */
const checkPreconditions = (
	req: Request,
	existingInstance: InstanceRow | null,
): Effect.Effect<void, DavError> => {
	const ifMatch = req.headers.get("If-Match");
	const ifNoneMatch = req.headers.get("If-None-Match");
	const ifScheduleTagMatch = req.headers.get("If-Schedule-Tag-Match");
	if (existingInstance === null) {
		// new-instance: any If-Match value is a precondition failure since
		// no current ETag exists; If-Schedule-Tag-Match likewise (no current tag).
		return ifMatch !== null || ifScheduleTagMatch !== null
			? preconditionFailed()
			: Effect.void;
	}
	const failed =
		(ifMatch !== null &&
			ifMatch !== "*" &&
			ifMatch !== existingInstance.etag) ||
		ifNoneMatch === "*" ||
		(ifScheduleTagMatch !== null &&
			ifScheduleTagMatch !== existingInstance.scheduleTag);
	return failed ? preconditionFailed() : Effect.void;
};

/**
 * Read the body as strict UTF-8. RFC 5545 §6 and RFC 6350 §3.1 both require it,
 * so an invalid byte sequence fails here rather than silently becoming U+FFFD
 * replacements that would later corrupt XML responses.
 */
const readUtf8Body = (
	req: Request,
	entityType: EntityType,
): Effect.Effect<string, DavError> =>
	Effect.promise(() => req.arrayBuffer()).pipe(
		Effect.flatMap((buffer) =>
			Effect.try({
				try: () =>
					new TextDecoder("utf-8", { fatal: true }).decode(
						new Uint8Array(buffer),
					),
				catch: () => undefined,
			}),
		),
		Effect.catch(() =>
			forbidden(
				entityType === "icalendar"
					? "CALDAV:valid-calendar-data"
					: "CARDDAV:valid-address-data",
			),
		),
	);

/** The ETag, when the stored object is what was sent, and the RFC 6638 Schedule-Tag, when scheduling produced one */
const putHeaders = (result: ObjectPutResult): Record<string, string> =>
	Object.fromEntries([
		...Option.toArray(Option.map(result.etag, (etag) => ["ETag", etag])),
		...Option.toArray(
			Option.map(result.scheduleTag, (tag) => ["Schedule-Tag", tag]),
		),
	]);

/** Read and decode a PUT body; vCard is upgraded to canonical 4.0 on ingest */
const parsePutBody = traced("dav.put.parseBody")(function* (
	req: Request,
	entityType: EntityType,
) {
	const body = yield* readUtf8Body(req, entityType);
	return entityType === "icalendar"
		? yield* decodeICalendar(body)
		: upgradeToV4(yield* decodeVCard(body));
});

/** Handles PUT for CalDAV/CardDAV instances (create or replace). */
export const putHandler = (
	path: ResolvedDavPath,
	ctx: HttpRequestContext,
	req: Request,
): Effect.Effect<
	Response,
	DavError | DatabaseError,
	InstanceService | ObjectWriter
> =>
	Effect.gen(function* () {
		// Authentication precedes any path-shape branching so anonymous probes cannot learn resource topology
		if (ctx.auth._tag !== "Authenticated") {
			return yield* unauthorized();
		}
		const principal = ctx.auth.principal;
		if (path.kind !== "new-instance" && path.kind !== "instance") {
			return yield* methodNotAllowed();
		}
		// Slug shape is enforced on creation only; an update keeps whatever slug the resource has
		if (path.kind === "new-instance" && !isValidInstanceSlug(path.slug)) {
			return yield* forbidden();
		}

		const { entityType } = yield* resolveContentType(
			req.headers.get("Content-Type") ?? "",
			path.namespace,
		);

		const existingInstance =
			path.kind === "instance"
				? yield* (yield* InstanceService).findById(path.instanceId)
				: null;
		yield* checkPreconditions(req, existingInstance);

		const doc = yield* parsePutBody(req, entityType);
		const target: WriteTarget =
			path.kind === "new-instance"
				? { kind: "create", collectionId: path.collectionId, slug: path.slug }
				: existingInstance === null
					? yield* preconditionFailed()
					: { kind: "replace", instance: existingInstance };
		const writer = yield* ObjectWriter;
		const result = yield* writer.put({
			actingPrincipalId: principal.principalId,
			target,
			doc,
			suppressReply: suppressesReply(req.headers),
		});
		return new Response(null, {
			status: result.created ? HTTP_CREATED : HTTP_NO_CONTENT,
			headers: putHeaders(result),
		});
	});
