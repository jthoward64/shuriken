// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Resolving the server's push key material.
//
// The VAPID keypair and the topic derivation key are generated on first use
// and stored, so a fresh deployment needs no configuration. Setting
// PUSH_VAPID_PUBLIC_KEY and PUSH_VAPID_PRIVATE_KEY overrides the stored pair,
// which is how an operator rotates the key or shares one between environments.
//
// The topic key is never overridable: it is what every push topic on the
// server is derived from, and changing it would silently invalidate every
// client's view of which resource a message refers to.
// ---------------------------------------------------------------------------

import { type Context, Effect, Option, Redacted } from "effect";
import { AppConfigService, type AppConfigType } from "#src/config.ts";
import { randomBase64Url } from "#src/data/base64url.ts";
import { traced } from "#src/observability/traced.ts";
import { PushRepository } from "#src/services/push/repository.ts";
import type { PushKeyMaterial } from "#src/services/push/service.ts";
import { TOPIC_KEY_BYTES } from "#src/services/push/topic.ts";
import {
	decodeBase64UrlOrFail,
	generateVapidKeyPair,
} from "#src/services/push/webpush/keys.ts";

export interface ResolvedKeyMaterial {
	readonly material: PushKeyMaterial;
	/**
	 * The superseded key, present only on the one replica whose rotation swap
	 * landed. The key-rotation broadcast has to be signed with it, since that
	 * is the key the clients' subscriptions are still bound to.
	 */
	readonly rotatedFrom: Option.Option<PushKeyMaterial>;
}

/**
 * Loads the stored key material, minting it on first use, then applies any
 * configured VAPID override. Run once at layer build: the values are fixed for
 * the life of the process, and a configuration change needs a restart anyway.
 */
/**
 * RFC 8292 section 2.1: `sub` is a contact for whoever runs *this* server, so a
 * push service can reach an operator whose messages are causing trouble. The
 * configured value wins; the admin address is the next best thing we know.
 */
export const vapidSubject = (config: AppConfigType): string =>
	Option.getOrElse(config.push.vapidSubject, () =>
		Option.match(config.auth.adminEmail, {
			onSome: (email) => `mailto:${email}`,
			onNone: () => "mailto:postmaster@localhost",
		}),
	);

/** First boot: generate the keypair and the topic key, and store them */
const mintServerKey = traced("push.mintServerKey")(function* (
	repo: Context.Service.Shape<typeof PushRepository>,
) {
	const generated = yield* generateVapidKeyPair();
	return yield* repo.ensureServerKey({
		vapidPublicKey: generated.publicKey,
		vapidPrivateKey: Redacted.make(generated.privateKey),
		topicKey: Redacted.make(randomBase64Url(TOPIC_KEY_BYTES)),
	});
});

export const resolveKeyMaterial = traced("push.resolveKeyMaterial")(
	function* () {
		const config = yield* AppConfigService;
		const repo = yield* PushRepository;

		const existing = yield* repo.findServerKey;
		const stored =
			Option.getOrUndefined(existing) ?? (yield* mintServerKey(repo));

		// Both halves must come from the same source: a public key from config
		// paired with a stored private key would sign tokens no push service
		// could verify.
		const overridden =
			config.push.vapidPublicKey !== "" &&
			Redacted.value(config.push.vapidPrivateKey) !== "";

		const topicKey = yield* decodeBase64UrlOrFail(
			"topicKey",
			Redacted.value(stored.topicKey),
		);

		const current: PushKeyMaterial = {
			vapidPublicKey: stored.vapidPublicKey,
			vapidPrivateKey: Redacted.value(stored.vapidPrivateKey),
			topicKey,
		};

		if (!overridden || config.push.vapidPublicKey === stored.vapidPublicKey) {
			return { material: current, rotatedFrom: Option.none() };
		}

		// Configuration names a key the stored row does not have, so this is a
		// rotation. The swap is a compare-and-set: whichever replica wins it is
		// the one that tells clients their old key is dead (section 6.2.1).
		const won = yield* repo.rotateVapidKey(stored.vapidPublicKey, {
			publicKey: config.push.vapidPublicKey,
			privateKey: config.push.vapidPrivateKey,
		});
		yield* Effect.logInfo("push.vapid: key rotated", {
			broadcastFromThisReplica: won,
		});
		return {
			material: {
				vapidPublicKey: config.push.vapidPublicKey,
				vapidPrivateKey: Redacted.value(config.push.vapidPrivateKey),
				topicKey,
			},
			rotatedFrom: won ? Option.some(current) : Option.none(),
		} satisfies ResolvedKeyMaterial;
	},
);
