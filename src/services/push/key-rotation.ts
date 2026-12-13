// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// VAPID key rotation (draft section 6.2.1).
//
// A client's subscription is bound to the VAPID key it was created with, so a
// server that changes keys silently leaves every client with a subscription
// the push service will refuse. The remedy is one last message signed with the
// key that is going away, telling clients to fetch the new one and re-register.
//
// Only the replica whose compare-and-swap of the stored key landed has
// `rotatedFrom` set, so the broadcast happens once per rotation rather than
// once per replica.
// ---------------------------------------------------------------------------

import { Effect, Option } from "effect";
import { AppConfigService } from "#src/config.ts";
import { traced } from "#src/observability/traced.ts";
import { deliverPushMessage } from "#src/services/push/delivery.ts";
import { buildKeyRotationMessage } from "#src/services/push/message.ts";
import { PushRepository } from "#src/services/push/repository.ts";
import { vapidSubject } from "#src/services/push/server-key.ts";
import { PushService } from "#src/services/push/service.ts";
import { makeVapidSigner } from "#src/services/push/webpush/vapid.ts";

/**
 * Draft section 6.2.1: when the VAPID key changes, clients holding the old one
 * have to be told, because their subscriptions are bound to it and will stop
 * working. The message carries no topic and names only the `transports`
 * property, and it is signed with the *old* key - the new one would be
 * rejected by the very subscriptions it is meant to reach.
 */
export const broadcastKeyRotation = traced("push.broadcastKeyRotation")(
	function* () {
		const push = yield* PushService;
		const oldKey = Option.getOrUndefined(push.rotatedFrom);
		if (oldKey === undefined) {
			return;
		}
		const repo = yield* PushRepository;
		const config = yield* AppConfigService;
		const body = yield* buildKeyRotationMessage();
		// Signed with the superseded key, which is what the subscriptions about to
		// be told about the change are still bound to
		const oldSigner = yield* makeVapidSigner(
			oldKey.vapidPublicKey,
			oldKey.vapidPrivateKey,
			vapidSubject(config),
		);
		const subscriptions = yield* repo.listActiveSubscriptions(
			Temporal.Now.instant(),
		);
		yield* Effect.logInfo("push.vapid: broadcasting key rotation", {
			subscriptions: subscriptions.length,
		});
		yield* Effect.forEach(
			subscriptions,
			(subscription) =>
				deliverPushMessage(
					// The Topic header is a dedup key, and this message must not
					// replace, or be replaced by, a resource notification
					{ subscription, body, topic: "vapid-rotation", urgency: "high" },
					oldSigner,
				).pipe(
					Effect.catchCause((cause) =>
						Effect.logWarning("push.vapid: rotation notice failed", {
							subscriptionId: subscription.id,
							cause,
						}),
					),
				),
			{ concurrency: config.push.deliveryConcurrency, discard: true },
		);
	},
);
