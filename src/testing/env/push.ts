// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// In-memory PushService for unit tests.
//
// `describe` runs the real topic derivation and capability table against a
// fixed key, so PROPFIND assertions exercise the same code production does and
// a topic stays stable across runs. The registration methods are not reachable
// from the handlers these doubles serve; an integration test covers those.
// ---------------------------------------------------------------------------

import { Effect, Layer, Option } from "effect";
import { type CryptoBytes, utf8Bytes } from "#src/data/bytes.ts";
import {
	capabilitiesFor,
	type PushResource,
	toResourceRow,
} from "#src/services/push/resource.ts";
import { PushService } from "#src/services/push/service.ts";
import { deriveTopic } from "#src/services/push/topic.ts";

const TEST_TOPIC_KEY: CryptoBytes = utf8Bytes("shuriken-test-topic-key");

/** The example application-server key from RFC 8292 section 2.4 */
const TEST_VAPID_PUBLIC_KEY =
	"BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dRuU_RCPCfA5aq9ojSwk5Y2EmClBPs";

/** A well-formed Authorization value; the real signer is covered by its own test */
const TEST_VAPID_HEADER = `vapid t=test.test.test, k=${TEST_VAPID_PUBLIC_KEY}`;

export const TestPushServiceLayer = Layer.succeed(PushService, {
	keyMaterial: {
		vapidPublicKey: TEST_VAPID_PUBLIC_KEY,
		vapidPrivateKey: "",
		topicKey: TEST_TOPIC_KEY,
	},
	vapidSigner: { authorizationFor: () => Effect.succeed(TEST_VAPID_HEADER) },
	rotatedFrom: Option.none(),
	topicFor: (resource: PushResource) =>
		deriveTopic(TEST_TOPIC_KEY, toResourceRow(resource)),
	describe: (resource: PushResource) =>
		deriveTopic(TEST_TOPIC_KEY, toResourceRow(resource)).pipe(
			Effect.map((topic) => ({
				topic,
				vapidPublicKey: TEST_VAPID_PUBLIC_KEY,
				capabilities: capabilitiesFor(resource),
			})),
		),
	register: () =>
		Effect.die(new Error("TestPushServiceLayer does not register")),
	unregister: () => Effect.succeed(false),
	ownedRegistrations: () => Effect.succeed([]),
});
