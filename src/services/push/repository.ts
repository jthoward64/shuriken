// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { InferSelectModel } from "drizzle-orm";
import type { Effect, Option, Redacted } from "effect";
import { Context } from "effect";
import type { Temporal } from "temporal-polyfill";
import type {
	pushOutbox,
	pushServerKey,
	pushSubscription,
} from "#src/db/drizzle/schema/push.ts";
import type { DatabaseError } from "#src/domain/errors.ts";
import type { PrincipalId, PushSubscriptionId } from "#src/domain/ids.ts";
import type { PushResourceUrl } from "#src/services/push/push-resource-url.ts";
import type {
	PushDepth,
	PushResourceRow,
} from "#src/services/push/resource.ts";

export type PushSubscriptionRow = InferSelectModel<typeof pushSubscription>;
export type PushOutboxRow = InferSelectModel<typeof pushOutbox>;
export type PushServerKeyRow = InferSelectModel<typeof pushServerKey>;

/**
 * A registration as the DAV edge has negotiated it: the triggers are already
 * downgraded to what the resource supports, and the expiry is already clamped.
 */
export interface PushSubscriptionInput {
	readonly resource: PushResourceRow;
	readonly ownerPrincipalId: PrincipalId;
	readonly pushResource: PushResourceUrl;
	readonly contentEncoding: string;
	readonly p256dh: string;
	readonly authSecret: string;
	readonly contentDepth: Option.Option<PushDepth>;
	readonly propertyDepth: Option.Option<PushDepth>;
	readonly propertyProps: Option.Option<ReadonlyArray<string>>;
	readonly expiresAt: Temporal.Instant;
}

export interface PushServerKeyInput {
	readonly vapidPublicKey: string;
	readonly vapidPrivateKey: Redacted.Redacted<string>;
	readonly topicKey: Redacted.Redacted<string>;
}

export interface PushRepositoryShape {
	readonly findSubscriptionById: (
		id: PushSubscriptionId,
	) => Effect.Effect<Option.Option<PushSubscriptionRow>, DatabaseError>;

	/**
	 * Draft section 3.2: registering an already-registered push resource for the
	 * same DAV resource updates that registration rather than adding a second.
	 */
	readonly upsertSubscription: (
		input: PushSubscriptionInput,
	) => Effect.Effect<PushSubscriptionRow, DatabaseError>;

	/** True when a row was removed; false when there was nothing to remove */
	readonly deleteSubscription: (
		id: PushSubscriptionId,
		ownerPrincipalId: PrincipalId,
	) => Effect.Effect<boolean, DatabaseError>;

	/**
	 * Narrows a set of registration ids to the ones this principal owns, for
	 * the Push-Dont-Notify header (draft section 7.1).
	 */
	readonly filterOwnedSubscriptions: (
		ids: ReadonlyArray<PushSubscriptionId>,
		ownerPrincipalId: PrincipalId,
	) => Effect.Effect<ReadonlyArray<PushSubscriptionId>, DatabaseError>;

	readonly deleteSubscriptions: (
		ids: ReadonlyArray<PushSubscriptionId>,
	) => Effect.Effect<void, DatabaseError>;

	/** Unexpired subscriptions registered against one resource */
	readonly listSubscriptionsForResource: (
		resource: PushResourceRow,
		now: Temporal.Instant,
	) => Effect.Effect<ReadonlyArray<PushSubscriptionRow>, DatabaseError>;

	/** Every unexpired subscription, for the VAPID key-rotation broadcast */
	readonly listActiveSubscriptions: (
		now: Temporal.Instant,
	) => Effect.Effect<ReadonlyArray<PushSubscriptionRow>, DatabaseError>;

	readonly recordDeliverySuccess: (
		id: PushSubscriptionId,
		at: Temporal.Instant,
	) => Effect.Effect<void, DatabaseError>;

	readonly recordDeliveryFailure: (
		id: PushSubscriptionId,
	) => Effect.Effect<void, DatabaseError>;

	/** Draft section 3.4: an expired subscription MUST NOT be notified */
	readonly deleteExpired: (
		now: Temporal.Instant,
	) => Effect.Effect<number, DatabaseError>;

	/**
	 * Draft section 4.4: drops subscriptions that have been failing since
	 * before `cutoff`, having never succeeded or not succeeded since.
	 */
	readonly deleteStaleFailing: (
		cutoff: Temporal.Instant,
	) => Effect.Effect<number, DatabaseError>;

	/**
	 * Takes ownership of the pending changes for up to `maxResources`
	 * resources and removes them from the outbox, skipping any resource
	 * another replica is already draining.
	 */
	readonly claimOutbox: (
		maxResources: number,
	) => Effect.Effect<ReadonlyArray<PushOutboxRow>, DatabaseError>;

	/** The stored key material, absent before first use */
	readonly findServerKey: Effect.Effect<
		Option.Option<PushServerKeyRow>,
		DatabaseError
	>;

	/**
	 * Stores the key material unless another replica got there first, then
	 * returns whichever row won. Never overwrites an existing key.
	 */
	readonly ensureServerKey: (
		input: PushServerKeyInput,
	) => Effect.Effect<PushServerKeyRow, DatabaseError>;

	/**
	 * Compare-and-swap of the stored VAPID pair, used when configuration names
	 * a different key than the one on record. True only for the caller whose
	 * swap landed, so exactly one replica in a cluster sends the key-rotation
	 * broadcast that draft section 6.2.1 asks for.
	 */
	readonly rotateVapidKey: (
		expectedPublicKey: string,
		next: {
			readonly publicKey: string;
			readonly privateKey: Redacted.Redacted<string>;
		},
	) => Effect.Effect<boolean, DatabaseError>;
}

export class PushRepository extends Context.Service<
	PushRepository,
	PushRepositoryShape
>()("PushRepository") {}
