// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Push-Dont-Notify (draft section 4.2).
//
// A client sends this with the request that causes a change, to keep the
// server from pushing that change back to it. Two forms:
//
//   Push-Dont-Notify: "https://example.com/dav/push-subscriptions/<id>"
//   Push-Dont-Notify: *
//
// The change itself is detected by Postgres triggers, which cannot see HTTP
// headers, so the named registrations are handed down as a transaction-local
// setting the trigger reads. `set_config(..., is_local => true)` is scoped to
// the surrounding transaction, which makes it safe on a pooled connection and
// impossible to leak into the next request.
//
// Section 7.1: a client may only suppress its own registrations, so the ids
// are filtered by ownership before they reach the database. Section 4.2: "A
// server MUST ignore invalid values", so anything unparseable is dropped
// rather than failing the request.
// ---------------------------------------------------------------------------

import { sql } from "drizzle-orm";
import { Effect, Option } from "effect";
import type { DatabaseClient } from "#src/db/client.ts";
import { runDbRaw } from "#src/db/query.ts";
import { withTransaction } from "#src/db/transaction.ts";
import type { DatabaseError } from "#src/domain/errors.ts";
import {
	isUuid,
	type PrincipalId,
	PushSubscriptionId,
} from "#src/domain/ids.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { traced } from "#src/observability/traced.ts";
import { PushService } from "#src/services/push/service.ts";

const PUSH_DONT_NOTIFY_HEADER = "Push-Dont-Notify";

/** The GUC the trigger functions read; see the push triggers migration */
const GUC_NAME = "shuriken.push_dont_notify";

/** The asterisk form asks for no notification at all in this context */
const SUPPRESS_ALL = "*";

const REGISTRATION_PATH = /^\/dav\/push-subscriptions\/([0-9a-fA-F-]{36})$/u;

/** A quoted-string list element, with surrounding whitespace and quotes */
const QUOTED_VALUE = /^\s*"(.*)"\s*$/u;

export type PushSuppression =
	| { readonly kind: "all" }
	| { readonly kind: "some"; readonly ids: ReadonlyArray<PushSubscriptionId> };

/**
 * The registration id a value names, absent when the value is not one of this
 * server's registration URLs. Section 4.2 requires the client to echo the URL
 * exactly as the `Location` header gave it, so only that shape is recognised.
 */
const registrationIdOf = (value: string): Option.Option<PushSubscriptionId> => {
	const quoted = QUOTED_VALUE.exec(value);
	if (quoted === null) {
		return Option.none();
	}
	const parsed = URL.parse(quoted[1] as string);
	if (parsed === null) {
		return Option.none();
	}
	const match = REGISTRATION_PATH.exec(parsed.pathname);
	const id = match?.[1];
	return id !== undefined && isUuid(id)
		? Option.some(PushSubscriptionId(id))
		: Option.none();
};

/**
 * Reads the header. `None` when it is absent or names nothing recognisable,
 * so the caller can skip the transaction entirely in the common case.
 */
export const parsePushDontNotify = (
	headers: Headers,
): Option.Option<PushSuppression> => {
	const raw = headers.get(PUSH_DONT_NOTIFY_HEADER);
	if (raw === null) {
		return Option.none();
	}
	if (raw.trim() === SUPPRESS_ALL) {
		return Option.some({ kind: "all" });
	}
	// Multiple values may arrive as a list or across several header lines;
	// `Headers.get` joins the latter with ", " either way
	const ids = raw
		.split(",")
		.map(registrationIdOf)
		.filter(Option.isSome)
		.map((option) => option.value);
	return ids.length === 0 ? Option.none() : Option.some({ kind: "some", ids });
};

/**
 * Runs `body` with the suppression in force, if the request asked for any.
 *
 * `withTransaction` joins an outer transaction when one is already open, so a
 * handler that opens its own still sees the setting; and the cost of opening
 * one here is paid only by requests that send the header.
 */
export const withPushSuppression = <A, E, R>(
	ctx: HttpRequestContext,
	body: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | DatabaseError, R | PushService | DatabaseClient> => {
	const requested = parsePushDontNotify(ctx.headers);
	if (Option.isNone(requested) || ctx.auth._tag !== "Authenticated") {
		return body;
	}
	return withTransaction(
		applySuppression(requested.value, ctx.auth.principal.principalId).pipe(
			Effect.andThen(body),
		),
	);
};

const applySuppression = traced("dav.pushDontNotify")(function* (
	suppression: PushSuppression,
	actingPrincipalId: PrincipalId,
) {
	const value = yield* resolveGucValue(suppression, actingPrincipalId);
	if (value === "") {
		return;
	}
	yield* Effect.logDebug("dav.pushDontNotify: applying", { value });
	yield* runDbRaw("set_push_dont_notify", (db) =>
		db.execute(sql`select set_config(${GUC_NAME}, ${value}, true)`),
	);
});

const resolveGucValue = traced("dav.pushDontNotify.resolve")(function* (
	suppression: PushSuppression,
	actingPrincipalId: PrincipalId,
) {
	if (suppression.kind === "all") {
		return SUPPRESS_ALL;
	}
	const push = yield* PushService;
	const owned = yield* push.ownedRegistrations(
		suppression.ids,
		actingPrincipalId,
	);
	return owned.join(",");
});
