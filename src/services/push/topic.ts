// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Push topics (draft section 2.1).
//
// A topic identifies a resource for push purposes and must be unique across
// the server and stable for the resource's lifetime. Rather than store one per
// resource, it is derived: HMAC-SHA-256 over the resource's address under a
// server-held key, truncated to 128 bits.
//
// Deriving rather than storing means no table, no backfill for resources that
// predate this feature, and no way for a topic to go missing. Truncation keeps
// it inside the 32-character limit of Web Push's `Topic` header, which the
// worker uses for message replacement.
//
// The key is written once and never rotated: rotating it would silently change
// every topic on the server, and clients match incoming messages against the
// topic they read from the resource.
// ---------------------------------------------------------------------------

import { Effect } from "effect";
import { toBase64Url } from "#src/data/base64url.ts";
import { type CryptoBytes, utf8Bytes } from "#src/data/bytes.ts";
import { traced } from "#src/observability/traced.ts";
import { PushCryptoError } from "#src/services/push/errors.ts";
import type { PushResourceRow } from "#src/services/push/resource.ts";

/** 16 bytes of HMAC output, which is 22 base64url characters */
const TOPIC_BYTES = 16;

/** Bytes of entropy in the derivation key */
export const TOPIC_KEY_BYTES = 32;

export const deriveTopic = traced("push.deriveTopic")(function* (
	topicKey: CryptoBytes,
	resource: PushResourceRow,
) {
	const mac = yield* Effect.tryPromise({
		try: async () => {
			const key = await crypto.subtle.importKey(
				"raw",
				topicKey,
				{ name: "HMAC", hash: "SHA-256" },
				false,
				["sign"],
			);
			const signature = await crypto.subtle.sign(
				"HMAC",
				key,
				utf8Bytes(`${resource.resourceType}:${resource.resourceId}`),
			);
			return new Uint8Array(signature);
		},
		catch: (cause) => new PushCryptoError({ operation: "deriveTopic", cause }),
	});
	return toBase64Url(mac.slice(0, TOPIC_BYTES));
});
