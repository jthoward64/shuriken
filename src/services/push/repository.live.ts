// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, eq, inArray, sql } from "drizzle-orm";
import { Effect, Layer, Option, type Redacted } from "effect";
import type { Temporal } from "temporal-polyfill";
import { DatabaseClient } from "#src/db/client.ts";
import {
	pushOutbox,
	pushServerKey,
	pushSubscription,
} from "#src/db/drizzle/schema/index.ts";
import { runDbQuery } from "#src/db/query.ts";
import { DatabaseError } from "#src/domain/errors.ts";
import type { PrincipalId, PushSubscriptionId } from "#src/domain/ids.ts";
import type { PushResourceRow } from "#src/services/push/resource.ts";
import {
	PushRepository,
	type PushServerKeyInput,
	type PushSubscriptionInput,
} from "./repository.ts";

// ---------------------------------------------------------------------------
// PushRepository — Drizzle implementation
// ---------------------------------------------------------------------------

/**
 * How many more resources than the batch size to consider before filtering by
 * which advisory locks this replica wins. Without the slack, a replica whose
 * whole batch happens to be locked by another would come back empty while work
 * was still pending.
 */
const CLAIM_OVERFETCH = 4;

const resourceMatches = (resource: PushResourceRow) =>
	and(
		eq(pushSubscription.resourceType, resource.resourceType),
		eq(pushSubscription.resourceId, resource.resourceId),
	);

const findSubscriptionById = Effect.fn("PushRepository.findSubscriptionById")(
	function* (id: PushSubscriptionId) {
		yield* Effect.annotateCurrentSpan({ "push_subscription.id": id });
		yield* Effect.logTrace("repo.push.findSubscriptionById", { id });
		return yield* runDbQuery((db) =>
			db
				.select()
				.from(pushSubscription)
				.where(eq(pushSubscription.id, id))
				.limit(1),
		).pipe(Effect.map((r) => Option.fromNullishOr(r[0])));
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.findSubscriptionById failed", e.cause),
	),
);

const upsertSubscription = Effect.fn("PushRepository.upsertSubscription")(
	function* (input: PushSubscriptionInput) {
		yield* Effect.annotateCurrentSpan({
			"push.resource_type": input.resource.resourceType,
			"push.resource_id": input.resource.resourceId,
		});
		yield* Effect.logTrace("repo.push.upsertSubscription", {
			resource: input.resource,
		});
		const values = {
			resourceType: input.resource.resourceType,
			resourceId: input.resource.resourceId,
			ownerPrincipalId: input.ownerPrincipalId,
			pushResource: input.pushResource as string,
			contentEncoding: input.contentEncoding,
			p256dh: input.p256dh,
			authSecret: input.authSecret,
			contentDepth: Option.getOrNull(input.contentDepth),
			propertyDepth: Option.getOrNull(input.propertyDepth),
			propertyProps: Option.getOrNull(input.propertyProps),
			expiresAt: input.expiresAt,
		};
		const rows = yield* runDbQuery((db) =>
			db
				.insert(pushSubscription)
				.values(values)
				.onConflictDoUpdate({
					target: [
						pushSubscription.resourceType,
						pushSubscription.resourceId,
						pushSubscription.pushResource,
					],
					// A re-registration replaces the whole subscription, including
					// its owner: the encryption keys are bound to the push resource,
					// and the client may have rotated them.
					set: {
						ownerPrincipalId: values.ownerPrincipalId,
						contentEncoding: values.contentEncoding,
						p256dh: values.p256dh,
						authSecret: values.authSecret,
						contentDepth: values.contentDepth,
						propertyDepth: values.propertyDepth,
						propertyProps: values.propertyProps,
						expiresAt: values.expiresAt,
						consecutiveFailures: 0,
					},
				})
				.returning(),
		);
		const row = rows[0];
		return row === undefined
			? yield* Effect.fail(
					new DatabaseError({ cause: "upsertSubscription returned no row" }),
				)
			: row;
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.upsertSubscription failed", e.cause),
	),
);

const deleteSubscription = Effect.fn("PushRepository.deleteSubscription")(
	function* (id: PushSubscriptionId, ownerPrincipalId: PrincipalId) {
		yield* Effect.annotateCurrentSpan({ "push_subscription.id": id });
		yield* Effect.logTrace("repo.push.deleteSubscription", { id });
		// Draft section 7.1: another user's registration URL must look absent,
		// so ownership is part of the predicate rather than a separate check
		return yield* runDbQuery((db) =>
			db
				.delete(pushSubscription)
				.where(
					and(
						eq(pushSubscription.id, id),
						eq(pushSubscription.ownerPrincipalId, ownerPrincipalId),
					),
				)
				.returning({ id: pushSubscription.id }),
		).pipe(Effect.map((rows) => rows.length > 0));
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.deleteSubscription failed", e.cause),
	),
);

const filterOwnedSubscriptions = Effect.fn(
	"PushRepository.filterOwnedSubscriptions",
)(
	function* (
		ids: ReadonlyArray<PushSubscriptionId>,
		ownerPrincipalId: PrincipalId,
	) {
		if (ids.length === 0) {
			return [];
		}
		return yield* runDbQuery((db) =>
			db
				.select({ id: pushSubscription.id })
				.from(pushSubscription)
				.where(
					and(
						inArray(pushSubscription.id, [...ids]),
						eq(pushSubscription.ownerPrincipalId, ownerPrincipalId),
					),
				),
		).pipe(Effect.map((rows) => rows.map((row) => row.id)));
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.filterOwnedSubscriptions failed", e.cause),
	),
);

const deleteSubscriptions = Effect.fn("PushRepository.deleteSubscriptions")(
	function* (ids: ReadonlyArray<PushSubscriptionId>) {
		if (ids.length === 0) {
			return;
		}
		yield* Effect.logTrace("repo.push.deleteSubscriptions", {
			count: ids.length,
		});
		yield* runDbQuery((db) =>
			db.delete(pushSubscription).where(inArray(pushSubscription.id, [...ids])),
		);
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.deleteSubscriptions failed", e.cause),
	),
);

const listSubscriptionsForResource = Effect.fn(
	"PushRepository.listSubscriptionsForResource",
)(
	function* (resource: PushResourceRow, now: Temporal.Instant) {
		yield* Effect.logTrace("repo.push.listSubscriptionsForResource", {
			resource,
		});
		return yield* runDbQuery((db) =>
			db
				.select()
				.from(pushSubscription)
				.where(
					and(
						resourceMatches(resource),
						sql`${pushSubscription.expiresAt} > ${now.toString()}::timestamptz`,
					),
				),
		);
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.listSubscriptionsForResource failed", e.cause),
	),
);

const listActiveSubscriptions = Effect.fn(
	"PushRepository.listActiveSubscriptions",
)(
	function* (now: Temporal.Instant) {
		yield* Effect.logTrace("repo.push.listActiveSubscriptions");
		return yield* runDbQuery((db) =>
			db
				.select()
				.from(pushSubscription)
				.where(
					sql`${pushSubscription.expiresAt} > ${now.toString()}::timestamptz`,
				),
		);
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.listActiveSubscriptions failed", e.cause),
	),
);

const recordDeliverySuccess = Effect.fn("PushRepository.recordDeliverySuccess")(
	function* (id: PushSubscriptionId, at: Temporal.Instant) {
		yield* runDbQuery((db) =>
			db
				.update(pushSubscription)
				.set({ lastSuccessAt: at, consecutiveFailures: 0 })
				.where(eq(pushSubscription.id, id)),
		);
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.recordDeliverySuccess failed", e.cause),
	),
);

const recordDeliveryFailure = Effect.fn("PushRepository.recordDeliveryFailure")(
	function* (id: PushSubscriptionId) {
		yield* runDbQuery((db) =>
			db
				.update(pushSubscription)
				.set({
					consecutiveFailures: sql`${pushSubscription.consecutiveFailures} + 1`,
				})
				.where(eq(pushSubscription.id, id)),
		);
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.recordDeliveryFailure failed", e.cause),
	),
);

const deleteExpired = Effect.fn("PushRepository.deleteExpired")(
	function* (now: Temporal.Instant) {
		return yield* runDbQuery((db) =>
			db
				.delete(pushSubscription)
				.where(
					sql`${pushSubscription.expiresAt} <= ${now.toString()}::timestamptz`,
				)
				.returning({ id: pushSubscription.id }),
		).pipe(Effect.map((rows) => rows.length));
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.deleteExpired failed", e.cause),
	),
);

const deleteStaleFailing = Effect.fn("PushRepository.deleteStaleFailing")(
	function* (cutoff: Temporal.Instant) {
		// Only subscriptions that are currently failing are candidates; one that
		// has simply never been notified has no failures and is left alone.
		//
		// A subscription that has never succeeded ages from when it was
		// registered, which its uuidv7 key already encodes. Treating a NULL
		// last_success_at as "infinitely stale" would drop a registration made
		// while its push service happened to be down on the very first failed
		// attempt - the opposite of the tolerance section 4.4 asks for.
		return yield* runDbQuery((db) =>
			db
				.delete(pushSubscription)
				.where(
					and(
						sql`${pushSubscription.consecutiveFailures} > 0`,
						sql`coalesce(${pushSubscription.lastSuccessAt}, uuidv7_created_at(${pushSubscription.id})) < ${cutoff.toString()}::timestamptz`,
					),
				)
				.returning({ id: pushSubscription.id }),
		).pipe(Effect.map((rows) => rows.length));
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.deleteStaleFailing failed", e.cause),
	),
);

const claimOutbox = Effect.fn("PushRepository.claimOutbox")(
	function* (maxResources: number) {
		yield* Effect.logTrace("repo.push.claimOutbox", { maxResources });
		// Claiming is per resource, not per row, so one resource's pending
		// changes always merge into a single push message even when several
		// replicas are draining at once. pg_try_advisory_xact_lock lets a
		// replica skip a resource another already holds instead of waiting on
		// it, and the lock is released when this statement's transaction ends.
		//
		// Oldest-first ordering goes through min(id::text) because Postgres has
		// no min() for uuid; uuidv7 leads with its millisecond timestamp in
		// lowercase hex, so ordering the text form is ordering by time.
		return yield* runDbQuery((db) =>
			db
				.delete(pushOutbox)
				.where(
					sql`(${pushOutbox.resourceType}, ${pushOutbox.resourceId}) IN (
						SELECT candidates.resource_type, candidates.resource_id
						FROM (
							SELECT resource_type, resource_id
							FROM push_outbox
							GROUP BY resource_type, resource_id
							ORDER BY min(id::text)
							LIMIT ${maxResources * CLAIM_OVERFETCH}
						) AS candidates
						WHERE pg_try_advisory_xact_lock(
							hashtextextended(
								candidates.resource_type || ':' || candidates.resource_id::text,
								0
							)
						)
						LIMIT ${maxResources}
					)`,
				)
				.returning(),
		);
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.claimOutbox failed", e.cause),
	),
);

const findServerKey = Effect.fn("PushRepository.findServerKey")(
	function* () {
		return yield* runDbQuery((db) =>
			db.select().from(pushServerKey).limit(1),
		).pipe(Effect.map((r) => Option.fromNullishOr(r[0])));
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.findServerKey failed", e.cause),
	),
);

const ensureServerKey = Effect.fn("PushRepository.ensureServerKey")(
	function* (input: PushServerKeyInput) {
		// Two replicas booting together must end up on one key, so the insert
		// yields to whichever got there first and the row is then re-read.
		yield* runDbQuery((db) =>
			db
				.insert(pushServerKey)
				.values({
					singleton: true,
					vapidPublicKey: input.vapidPublicKey,
					vapidPrivateKey: input.vapidPrivateKey,
					topicKey: input.topicKey,
				})
				.onConflictDoNothing({ target: pushServerKey.singleton }),
		);
		const existing = yield* findServerKey();
		return Option.isSome(existing)
			? existing.value
			: yield* Effect.fail(
					new DatabaseError({ cause: "push server key vanished after insert" }),
				);
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.ensureServerKey failed", e.cause),
	),
);

const rotateVapidKey = Effect.fn("PushRepository.rotateVapidKey")(
	function* (
		expectedPublicKey: string,
		next: {
			readonly publicKey: string;
			readonly privateKey: Redacted.Redacted<string>;
		},
	) {
		// The WHERE clause is the claim: a second replica running the same swap
		// finds the row already carrying the new key and updates nothing
		return yield* runDbQuery((db) =>
			db
				.update(pushServerKey)
				.set({
					vapidPublicKey: next.publicKey,
					vapidPrivateKey: next.privateKey,
				})
				.where(eq(pushServerKey.vapidPublicKey, expectedPublicKey))
				.returning({ id: pushServerKey.id }),
		).pipe(Effect.map((rows) => rows.length > 0));
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.push.rotateVapidKey failed", e.cause),
	),
);

export const PushRepositoryLive = Layer.effect(
	PushRepository,
	Effect.gen(function* () {
		const dc = yield* DatabaseClient;
		const run = <A, E>(
			e: Effect.Effect<A, E, DatabaseClient>,
		): Effect.Effect<A, E> => Effect.provideService(e, DatabaseClient, dc);
		return {
			findSubscriptionById: (
				...args: Parameters<typeof findSubscriptionById>
			) => run(findSubscriptionById(...args)),
			upsertSubscription: (...args: Parameters<typeof upsertSubscription>) =>
				run(upsertSubscription(...args)),
			deleteSubscription: (...args: Parameters<typeof deleteSubscription>) =>
				run(deleteSubscription(...args)),
			filterOwnedSubscriptions: (
				...args: Parameters<typeof filterOwnedSubscriptions>
			) => run(filterOwnedSubscriptions(...args)),
			deleteSubscriptions: (...args: Parameters<typeof deleteSubscriptions>) =>
				run(deleteSubscriptions(...args)),
			listSubscriptionsForResource: (
				...args: Parameters<typeof listSubscriptionsForResource>
			) => run(listSubscriptionsForResource(...args)),
			listActiveSubscriptions: (
				...args: Parameters<typeof listActiveSubscriptions>
			) => run(listActiveSubscriptions(...args)),
			recordDeliverySuccess: (
				...args: Parameters<typeof recordDeliverySuccess>
			) => run(recordDeliverySuccess(...args)),
			recordDeliveryFailure: (
				...args: Parameters<typeof recordDeliveryFailure>
			) => run(recordDeliveryFailure(...args)),
			deleteExpired: (...args: Parameters<typeof deleteExpired>) =>
				run(deleteExpired(...args)),
			deleteStaleFailing: (...args: Parameters<typeof deleteStaleFailing>) =>
				run(deleteStaleFailing(...args)),
			claimOutbox: (...args: Parameters<typeof claimOutbox>) =>
				run(claimOutbox(...args)),
			findServerKey: run(findServerKey()),
			ensureServerKey: (...args: Parameters<typeof ensureServerKey>) =>
				run(ensureServerKey(...args)),
			rotateVapidKey: (...args: Parameters<typeof rotateVapidKey>) =>
				run(rotateVapidKey(...args)),
		};
	}),
);
