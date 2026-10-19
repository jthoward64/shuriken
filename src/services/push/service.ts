// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Effect, Option } from "effect";
import { Context } from "effect";
import type { Temporal } from "temporal-polyfill";
import type { CryptoBytes } from "#src/data/bytes.ts";
import type { DatabaseError } from "#src/domain/errors.ts";
import type { PrincipalId, PushSubscriptionId } from "#src/domain/ids.ts";
import type { PushCryptoError } from "#src/services/push/errors.ts";
import type {
	ParsedRegistration,
	PushRegisterRejected,
} from "#src/services/push/register.ts";
import type { PushSubscriptionRow } from "#src/services/push/repository.ts";
import type {
	PushCapabilities,
	PushResource,
} from "#src/services/push/resource.ts";
import type { VapidSigner } from "#src/services/push/webpush/vapid.ts";

/**
 * The server's own key material, resolved once at layer build. The VAPID pair
 * comes from configuration when set and from the database otherwise; the topic
 * key is always the stored one, since rotating it would change every topic on
 * the server at once.
 */
export interface PushKeyMaterial {
	/** Uncompressed P-256 point, base64url, as published in `transports` */
	readonly vapidPublicKey: string;
	/** PKCS#8, base64url */
	readonly vapidPrivateKey: string;
	readonly topicKey: CryptoBytes;
}

/** What PROPFIND needs to emit the three push properties for a resource */
export interface PushResourceDescription {
	readonly topic: string;
	readonly vapidPublicKey: string;
	readonly capabilities: PushCapabilities;
}

export interface PushRegistration {
	readonly subscription: PushSubscriptionRow;
	/** The expiry actually granted, which the `Expires` header must report */
	readonly expiresAt: Temporal.Instant;
}

export interface PushServiceShape {
	readonly keyMaterial: PushKeyMaterial;

	/**
	 * Signs the VAPID `Authorization` header, holding the imported key and one
	 * token per push service rather than re-signing for every message.
	 */
	readonly vapidSigner: VapidSigner;

	/**
	 * The key this server has just rotated away from, present only on the
	 * replica whose rotation landed. The delivery worker signs the section
	 * 6.2.1 key-rotation broadcast with it, because that is the key the
	 * clients' existing subscriptions are bound to.
	 */
	readonly rotatedFrom: Option.Option<PushKeyMaterial>;

	/** The push topic for a resource, derived rather than stored */
	readonly topicFor: (
		resource: PushResource,
	) => Effect.Effect<string, PushCryptoError>;

	readonly describe: (
		resource: PushResource,
	) => Effect.Effect<PushResourceDescription, PushCryptoError>;

	/**
	 * Registers or updates a subscription, after downgrading the requested
	 * triggers to what the resource supports and clamping the requested expiry.
	 */
	readonly register: (
		resource: PushResource,
		ownerPrincipalId: PrincipalId,
		parsed: ParsedRegistration,
	) => Effect.Effect<PushRegistration, PushRegisterRejected | DatabaseError>;

	/** True when a registration was removed, false when there was none */
	readonly unregister: (
		id: PushSubscriptionId,
		ownerPrincipalId: PrincipalId,
	) => Effect.Effect<boolean, DatabaseError>;

	/**
	 * The registration ids named by a `Push-Dont-Notify` header that this
	 * principal actually owns. Section 7.1: a client cannot suppress another
	 * user's notifications by naming their registration.
	 */
	readonly ownedRegistrations: (
		ids: ReadonlyArray<PushSubscriptionId>,
		ownerPrincipalId: PrincipalId,
	) => Effect.Effect<ReadonlyArray<PushSubscriptionId>, DatabaseError>;
}

export class PushService extends Context.Service<
	PushService,
	PushServiceShape
>()("PushService") {}
