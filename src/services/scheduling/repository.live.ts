// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// SchedulingRepository — Drizzle implementation
// ---------------------------------------------------------------------------

import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { Duration, Effect, Layer, Match, Option, Schema } from "effect";
import type { IrComponent } from "#src/data/ir.ts";
import { DatabaseClient } from "#src/db/client.ts";
import {
	davCollection,
	davEntity,
	davInstance,
	davScheduleMessage,
	principal,
	scheduleReplyState,
	user,
} from "#src/db/drizzle/schema/index.ts";
import { runDbQuery, runDbRaw } from "#src/db/query.ts";
import { withTransaction } from "#src/db/transaction.ts";
import type { DatabaseError } from "#src/domain/errors.ts";
import {
	type CollectionId,
	EntityId,
	type InstanceId,
	type PrincipalId,
	ScheduleMessageId,
	UserId,
} from "#src/domain/ids.ts";
import { traced } from "#src/observability/traced.ts";
import type { CollectionRow } from "#src/services/collection/repository.ts";
import type { InstanceRow } from "#src/services/instance/repository.ts";
import { MailMessageSchema } from "#src/services/mailer/service.ts";
import type { PrincipalWithUser } from "#src/services/principal/repository.ts";
import { type AttemptOutcome, attemptFailed } from "./attempt-outcome.ts";
import { SchedulingRepository } from "./repository.ts";
import type {
	ClaimedScheduleMessage,
	QueuedScheduleMessage,
	ReplyStamp,
	ReplyStateKey,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const findPrincipalByCalAddress = traced(
	"SchedulingRepository.findPrincipalByCalAddress",
)(
	function* (calAddress: string) {
		yield* Effect.logTrace("repo.scheduling.findPrincipalByCalAddress", {
			calAddress,
		});
		const email = calAddress.toLowerCase().startsWith("mailto:")
			? calAddress.slice("mailto:".length)
			: calAddress;
		return yield* runDbQuery((db) =>
			db
				.select()
				.from(principal)
				.innerJoin(user, eq(user.principalId, principal.id))
				.where(and(eq(user.email, email), isNull(principal.deletedAt)))
				.limit(1),
		).pipe(
			Effect.map((r) =>
				Option.fromNullishOr(
					r[0]
						? ({
								principal: r[0].principal,
								user: r[0].user,
							} as PrincipalWithUser)
						: null,
				),
			),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning(
			"repo.scheduling.findPrincipalByCalAddress failed",
			e.cause,
		),
	),
);

const findSender = traced("SchedulingRepository.findSender")(
	function* (userId: UserId) {
		yield* Effect.annotateCurrentSpan({ "user.id": userId });
		const rows = yield* runDbQuery((db) =>
			db
				.select()
				.from(user)
				.innerJoin(principal, eq(user.principalId, principal.id))
				.where(eq(user.id, userId))
				.limit(1),
		);
		return Option.map(
			Option.fromNullishOr(rows[0]),
			(row): PrincipalWithUser => ({
				principal: row.principal,
				user: row.user,
			}),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.scheduling.findSender failed", e.cause),
	),
);

// A principal's scheduling Inbox or Outbox
const findSchedulingBox = traced("SchedulingRepository.findSchedulingBox")(
	function* (principalId: PrincipalId, box: "inbox" | "outbox") {
		yield* Effect.annotateCurrentSpan({ "principal.id": principalId });
		yield* Effect.logTrace("repo.scheduling.findSchedulingBox", {
			principalId,
			box,
		});
		return yield* runDbQuery((db) =>
			db
				.select()
				.from(davCollection)
				.where(
					and(
						eq(davCollection.ownerPrincipalId, principalId),
						eq(davCollection.collectionType, box),
						isNull(davCollection.deletedAt),
					),
				)
				.limit(1),
		).pipe(
			Effect.map((r) =>
				Option.fromNullishOr(r[0] as CollectionRow | undefined),
			),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.scheduling.findSchedulingBox failed", e.cause),
	),
);

const findDefaultCalendar = traced("SchedulingRepository.findDefaultCalendar")(
	function* (principalId: PrincipalId) {
		yield* Effect.annotateCurrentSpan({ "principal.id": principalId });
		yield* Effect.logTrace("repo.scheduling.findDefaultCalendar", {
			principalId,
		});
		// Step 1: get the inbox to read scheduleDefaultCalendarId
		const inbox = yield* runDbQuery((db) =>
			db
				.select({
					scheduleDefaultCalendarId: davCollection.scheduleDefaultCalendarId,
				})
				.from(davCollection)
				.where(
					and(
						eq(davCollection.ownerPrincipalId, principalId),
						eq(davCollection.collectionType, "inbox"),
						isNull(davCollection.deletedAt),
					),
				)
				.limit(1),
		).pipe(Effect.map((r) => r[0]));
		if (!inbox?.scheduleDefaultCalendarId) {
			return Option.none<CollectionRow>();
		}
		// Step 2: load the target calendar
		return yield* runDbQuery((db) =>
			db
				.select()
				.from(davCollection)
				.where(
					and(
						// biome-ignore lint/style/noNonNullAssertion: guarded by null check above
						eq(davCollection.id, inbox.scheduleDefaultCalendarId!),
						isNull(davCollection.deletedAt),
					),
				)
				.limit(1),
		).pipe(
			Effect.map((r) =>
				Option.fromNullishOr(r[0] as CollectionRow | undefined),
			),
		);
	},
);

const findSorByUid = traced("SchedulingRepository.findSorByUid")(
	function* (principalId: PrincipalId, uid: string) {
		yield* Effect.annotateCurrentSpan({
			"principal.id": principalId,
			"entity.logical_uid": uid,
		});
		yield* Effect.logTrace("repo.scheduling.findSorByUid", {
			principalId,
			uid,
		});
		return yield* runDbQuery((db) =>
			db
				.select({ instance: davInstance, collection: davCollection })
				.from(davInstance)
				.innerJoin(
					davCollection,
					eq(davCollection.id, davInstance.collectionId),
				)
				.innerJoin(davEntity, eq(davEntity.id, davInstance.entityId))
				.where(
					and(
						eq(davCollection.ownerPrincipalId, principalId),
						eq(davCollection.collectionType, "calendar"),
						eq(davEntity.logicalUid, uid),
						isNull(davInstance.deletedAt),
						isNull(davEntity.deletedAt),
						isNull(davCollection.deletedAt),
					),
				)
				.limit(1),
		).pipe(
			Effect.map((r) =>
				Option.fromNullishOr(
					r[0]
						? {
								instance: r[0].instance as InstanceRow,
								collection: r[0].collection as CollectionRow,
							}
						: null,
				),
			),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.scheduling.findSorByUid failed", e.cause),
	),
);

const findInboxInstance = traced("SchedulingRepository.findInboxInstance")(
	function* (inboxCollectionId: CollectionId, uid: string) {
		yield* Effect.annotateCurrentSpan({
			"collection.id": inboxCollectionId,
			"entity.logical_uid": uid,
		});
		yield* Effect.logTrace("repo.scheduling.findInboxInstance", {
			inboxCollectionId,
			uid,
		});
		return yield* runDbQuery((db) =>
			db
				.select({ instance: davInstance, entityId: davEntity.id })
				.from(davInstance)
				.innerJoin(davEntity, eq(davEntity.id, davInstance.entityId))
				.where(
					and(
						eq(davInstance.collectionId, inboxCollectionId),
						eq(davEntity.logicalUid, uid),
						isNull(davInstance.deletedAt),
						isNull(davEntity.deletedAt),
					),
				)
				.limit(1),
		).pipe(
			Effect.map((r) =>
				Option.fromNullishOr(
					r[0]
						? {
								instance: r[0].instance as InstanceRow,
								entityId: r[0].entityId as EntityId,
								components: [] as ReadonlyArray<IrComponent>,
							}
						: null,
				),
			),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.scheduling.findInboxInstance failed", e.cause),
	),
);

const decodeMailMessage = Schema.decodeUnknownOption(MailMessageSchema);

const queueMessage = traced("SchedulingRepository.queueMessage")(
	function* (msg: QueuedScheduleMessage) {
		yield* Effect.annotateCurrentSpan({
			"scheduling.recipient": msg.recipient,
			"scheduling.method": msg.method,
		});
		yield* Effect.logTrace("repo.scheduling.queueMessage", {
			recipient: msg.recipient,
			method: msg.method,
			supersedes: msg.supersedes,
		});
		const superseded = Option.filter(msg.entityId, () => msg.supersedes);
		yield* withTransaction(
			Effect.gen(function* () {
				yield* Option.match(superseded, {
					onNone: () => Effect.void,
					onSome: (entityId) =>
						runDbQuery((db) =>
							db
								.update(davScheduleMessage)
								.set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
								.where(
									and(
										eq(davScheduleMessage.entityId, entityId),
										sql`lower(${davScheduleMessage.recipient}) = ${msg.recipient.toLowerCase()}`,
										eq(davScheduleMessage.status, "pending"),
										isNull(davScheduleMessage.deletedAt),
									),
								),
						),
				});
				yield* runDbQuery((db) =>
					db.insert(davScheduleMessage).values({
						collectionId: msg.collectionId,
						entityId: Option.getOrNull(msg.entityId),
						sender: msg.sender,
						recipient: msg.recipient,
						method: msg.method,
						senderUserId: msg.senderUserId,
						payload: msg.payload,
						status: "pending",
					}),
				);
			}),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.scheduling.queueMessage failed", e.cause),
	),
);

const claimDue = traced("SchedulingRepository.claimDue")(
	function* (limit: number, lease: Duration.Duration) {
		const leaseSeconds = Duration.toSeconds(lease);
		const rows = yield* runDbQuery((db) =>
			db
				.update(davScheduleMessage)
				.set({
					nextAttemptAt: sql`now() + make_interval(secs => ${leaseSeconds})`,
					attempts: sql`${davScheduleMessage.attempts} + 1`,
					updatedAt: sql`now()`,
				})
				.where(
					inArray(
						davScheduleMessage.id,
						db
							.select({ id: davScheduleMessage.id })
							.from(davScheduleMessage)
							.where(
								and(
									eq(davScheduleMessage.status, "pending"),
									isNull(davScheduleMessage.deletedAt),
									lte(davScheduleMessage.nextAttemptAt, sql`now()`),
								),
							)
							.orderBy(davScheduleMessage.nextAttemptAt)
							.limit(limit)
							.for("update", { skipLocked: true }),
					),
				)
				.returning(),
		);
		const claimed: Array<ClaimedScheduleMessage> = [];
		for (const row of rows) {
			const id = ScheduleMessageId(row.id);
			const payload = decodeMailMessage(row.payload);
			if (Option.isNone(payload)) {
				yield* recordAttempt(
					id,
					attemptFailed("payload is not a mail message"),
				);
				continue;
			}
			claimed.push({
				id,
				entityId: Option.map(Option.fromNullishOr(row.entityId), EntityId),
				sender: row.sender,
				recipient: row.recipient,
				method: row.method,
				senderUserId: UserId(row.senderUserId),
				payload: payload.value,
				attempts: row.attempts,
			});
		}
		return claimed;
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.scheduling.claimDue failed", e.cause),
	),
);

const recordAttempt = traced("SchedulingRepository.recordAttempt")(
	function* (id: ScheduleMessageId, outcome: AttemptOutcome) {
		yield* Effect.annotateCurrentSpan({ "scheduling.message_id": id });
		const rows = yield* runDbQuery((db) =>
			db
				.update(davScheduleMessage)
				.set(
					Match.value(outcome).pipe(
						Match.discriminatorsExhaustive("kind")({
							delivered: () => ({
								status: "delivered" as const,
								deliveredAt: sql`now()`,
								diagnostics: null,
								updatedAt: sql`now()`,
							}),
							failed: ({ reason }) => ({
								status: "failed" as const,
								diagnostics: { reason },
								updatedAt: sql`now()`,
							}),
							retry: ({ at, reason }) => ({
								nextAttemptAt: at,
								diagnostics: { reason },
								updatedAt: sql`now()`,
							}),
						}),
					),
				)
				.where(eq(davScheduleMessage.id, id))
				.returning({ deletedAt: davScheduleMessage.deletedAt }),
		);
		return rows[0]?.deletedAt === null;
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.scheduling.recordAttempt failed", e.cause),
	),
);

const findLiveInstanceByEntity = traced(
	"SchedulingRepository.findLiveInstanceByEntity",
)(
	function* (entityId: EntityId) {
		yield* Effect.annotateCurrentSpan({ "entity.id": entityId });
		const rows = yield* runDbQuery((db) =>
			db
				.select()
				.from(davInstance)
				.where(
					and(
						eq(davInstance.entityId, entityId),
						isNull(davInstance.deletedAt),
					),
				)
				.limit(1),
		);
		return Option.fromNullishOr(rows[0]);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning(
			"repo.scheduling.findLiveInstanceByEntity failed",
			e.cause,
		),
	),
);

const listOpaqueCalendarCollections = traced(
	"SchedulingRepository.listOpaqueCalendarCollections",
)(
	function* (principalId: PrincipalId) {
		yield* Effect.annotateCurrentSpan({ "principal.id": principalId });
		yield* Effect.logTrace("repo.scheduling.listOpaqueCalendarCollections", {
			principalId,
		});
		return yield* runDbQuery((db) =>
			db
				.select()
				.from(davCollection)
				.where(
					and(
						eq(davCollection.ownerPrincipalId, principalId),
						eq(davCollection.collectionType, "calendar"),
						eq(davCollection.scheduleTransp, "opaque"),
						isNull(davCollection.deletedAt),
					),
				),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning(
			"repo.scheduling.listOpaqueCalendarCollections failed",
			e.cause,
		),
	),
);

const updateScheduleTag = traced("SchedulingRepository.updateScheduleTag")(
	function* (instanceId: InstanceId, scheduleTag: string) {
		yield* Effect.annotateCurrentSpan({ "instance.id": instanceId });
		yield* Effect.logTrace("repo.scheduling.updateScheduleTag", { instanceId });
		return yield* runDbQuery((db) =>
			db
				.update(davInstance)
				.set({ scheduleTag, updatedAt: sql`now()` })
				.where(
					and(eq(davInstance.id, instanceId), isNull(davInstance.deletedAt)),
				),
		).pipe(Effect.asVoid);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.scheduling.updateScheduleTag failed", e.cause),
	),
);

const lockSchedulingObject = traced(
	"SchedulingRepository.lockSchedulingObject",
)(function* (entityId: EntityId) {
	yield* runDbRaw("lock_scheduling_object", (db) =>
		db.execute(
			sql`select pg_advisory_xact_lock(hashtextextended(${`scheduling:${entityId}`}, 0))`,
		),
	);
});

// The stored form of an instance key: "" for the master
const storedRecurrenceKey = (key: ReplyStateKey): string =>
	Option.getOrElse(key.recurrenceKey, () => "");

const findReplyState = traced("SchedulingRepository.findReplyState")(
	function* (key: ReplyStateKey) {
		yield* Effect.annotateCurrentSpan({ "entity.id": key.entityId });
		const rows = yield* runDbQuery((db) =>
			db
				.select({
					sequence: scheduleReplyState.sequence,
					dtstamp: scheduleReplyState.dtstamp,
				})
				.from(scheduleReplyState)
				.where(
					and(
						eq(scheduleReplyState.entityId, key.entityId),
						eq(scheduleReplyState.attendee, key.attendee),
						eq(scheduleReplyState.recurrenceKey, storedRecurrenceKey(key)),
					),
				)
				.limit(1),
		);
		return Option.map(
			Option.fromNullishOr(rows[0]),
			(row): ReplyStamp => ({
				sequence: row.sequence,
				dtstamp: Option.fromNullishOr(row.dtstamp),
			}),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.scheduling.findReplyState failed", e.cause),
	),
);

const saveReplyState = traced("SchedulingRepository.saveReplyState")(
	function* (key: ReplyStateKey, stamp: ReplyStamp) {
		yield* Effect.annotateCurrentSpan({ "entity.id": key.entityId });
		const values = {
			sequence: stamp.sequence,
			dtstamp: Option.getOrNull(stamp.dtstamp),
		};
		return yield* runDbQuery((db) =>
			db
				.insert(scheduleReplyState)
				.values({
					entityId: key.entityId,
					attendee: key.attendee,
					recurrenceKey: storedRecurrenceKey(key),
					...values,
				})
				.onConflictDoUpdate({
					target: [
						scheduleReplyState.entityId,
						scheduleReplyState.attendee,
						scheduleReplyState.recurrenceKey,
					],
					set: values,
				}),
		).pipe(Effect.asVoid);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.scheduling.saveReplyState failed", e.cause),
	),
);

// ---------------------------------------------------------------------------
// Layer
// ---------------------------------------------------------------------------

export const SchedulingRepositoryLive = Layer.effect(
	SchedulingRepository,
	Effect.gen(function* () {
		const dc = yield* DatabaseClient;
		const run = <A, E>(
			e: Effect.Effect<A, E, DatabaseClient>,
		): Effect.Effect<A, E> => Effect.provideService(e, DatabaseClient, dc);
		return {
			findPrincipalByCalAddress: (
				...args: Parameters<typeof findPrincipalByCalAddress>
			) => run(findPrincipalByCalAddress(...args)),
			findSender: (...args: Parameters<typeof findSender>) =>
				run(findSender(...args)),
			findInbox: (principalId) => run(findSchedulingBox(principalId, "inbox")),
			findOutbox: (principalId) =>
				run(findSchedulingBox(principalId, "outbox")),
			findDefaultCalendar: (...args: Parameters<typeof findDefaultCalendar>) =>
				run(findDefaultCalendar(...args)),
			findSorByUid: (...args: Parameters<typeof findSorByUid>) =>
				run(findSorByUid(...args)),
			findInboxInstance: (...args: Parameters<typeof findInboxInstance>) =>
				run(findInboxInstance(...args)),
			queueMessage: (...args: Parameters<typeof queueMessage>) =>
				run(queueMessage(...args)),
			claimDue: (...args: Parameters<typeof claimDue>) =>
				run(claimDue(...args)),
			recordAttempt: (...args: Parameters<typeof recordAttempt>) =>
				run(recordAttempt(...args)),
			findLiveInstanceByEntity: (
				...args: Parameters<typeof findLiveInstanceByEntity>
			) => run(findLiveInstanceByEntity(...args)),
			updateScheduleTag: (...args: Parameters<typeof updateScheduleTag>) =>
				run(updateScheduleTag(...args)),
			lockSchedulingObject: (
				...args: Parameters<typeof lockSchedulingObject>
			) => run(lockSchedulingObject(...args)),
			findReplyState: (...args: Parameters<typeof findReplyState>) =>
				run(findReplyState(...args)),
			saveReplyState: (...args: Parameters<typeof saveReplyState>) =>
				run(saveReplyState(...args)),
			listOpaqueCalendarCollections: (
				...args: Parameters<typeof listOpaqueCalendarCollections>
			) => run(listOpaqueCalendarCollections(...args)),
		};
	}),
);
