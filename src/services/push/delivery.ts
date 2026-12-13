// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Posting one push message to one subscription (draft sections 4 and 6.4).
//
// The body is encrypted for the subscription's own keys before it leaves,
// which RFC 8291 and draft section 6 both make mandatory, and signed with the
// server's VAPID key so the push service can tell who sent it.
//
// The endpoint is a URL the client supplied, so it goes through the same SSRF
// discipline as an external calendar feed: the host is resolved and checked
// before every connection, including each redirect hop, because following a
// redirect blindly would connect to an address nothing validated. Two
// deliberate differences from that path - hosts an operator has allow-listed
// may resolve privately, so a self-hosted UnifiedPush server works; and the
// request is given a timeout, because a push service that accepts a connection
// and then stalls would otherwise hold a worker fiber for good.
// ---------------------------------------------------------------------------

import { Context, Effect, Layer } from "effect";
import { AppConfigService } from "#src/config.ts";
import { type CryptoBytes, utf8Bytes } from "#src/data/bytes.ts";
import { InternalError } from "#src/domain/errors.ts";
import { traced } from "#src/observability/traced.ts";
import {
	isBlockedAddress,
	NetworkGuardService,
} from "#src/platform/network-guard.ts";
import type { PushSubscriptionRow } from "#src/services/push/repository.ts";
import { encryptWebPushPayload } from "#src/services/push/webpush/encrypt.ts";
import {
	AUTH_SECRET_BYTES,
	decodeFixedLength,
	P256_PUBLIC_KEY_BYTES,
} from "#src/services/push/webpush/keys.ts";
import {
	audienceFor,
	type VapidSigner,
} from "#src/services/push/webpush/vapid.ts";

const HTTP_MULTIPLE_CHOICES = 300;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_GONE = 410;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_INTERNAL_SERVER_ERROR = 500;

/**
 * RFC 8030 section 5.2: how long the push service should hold an undelivered
 * message. A day is long enough for a phone that is off overnight, and short
 * enough that a client never wakes to a stale re-sync prompt.
 */
const TTL_SECONDS = 86_400;

/** RFC 8030 section 5.3 */
type Urgency = "very-low" | "low" | "normal" | "high";

/** What the worker does with a subscription after an attempt */
export type DeliveryOutcome =
	/** Delivered; clear the failure count */
	| { readonly kind: "delivered" }
	/** The push service says this endpoint is gone; drop it now */
	| { readonly kind: "gone"; readonly status: number }
	/** Temporary; count the failure and try again next time */
	| { readonly kind: "retry"; readonly reason: string };

export interface PushDelivery {
	readonly subscription: PushSubscriptionRow;
	readonly body: string;
	/** The dedup key for RFC 8030's `Topic` header */
	readonly topic: string;
	readonly urgency: Urgency;
}

/** Rejects a host that resolves to nothing, or to an address we do not dial */
const assertHostAllowed = traced("push.assertHostAllowed")(function* (
	hostname: string,
) {
	const config = yield* AppConfigService;
	if (config.push.allowedPrivateHosts.includes(hostname.toLowerCase())) {
		return;
	}
	const guard = yield* NetworkGuardService;
	const addresses = yield* guard.resolveAddresses(hostname);
	if (addresses.length === 0 || addresses.some(isBlockedAddress)) {
		return yield* Effect.fail(
			new InternalError({
				cause: new Error(`push resource host is not allowed: ${hostname}`),
			}),
		);
	}
});

const isRedirect = (status: number): boolean =>
	status >= HTTP_MULTIPLE_CHOICES && status < HTTP_BAD_REQUEST;

/** Draft section 4.4: 404 and 410 mean the subscription no longer exists */
const classify = (status: number): DeliveryOutcome => {
	if (status < HTTP_MULTIPLE_CHOICES) {
		return { kind: "delivered" };
	}
	if (status === HTTP_NOT_FOUND || status === HTTP_GONE) {
		return { kind: "gone", status };
	}
	if (
		status === HTTP_TOO_MANY_REQUESTS ||
		status >= HTTP_INTERNAL_SERVER_ERROR
	) {
		return { kind: "retry", reason: `push service returned ${status}` };
	}
	// A 4xx that is not 404/410 means this server built a bad request. Retrying
	// it unchanged cannot help, but the subscription itself may be fine, so it
	// is counted as a failure rather than dropped outright.
	return {
		kind: "retry",
		reason: `push service rejected the request (${status})`,
	};
};

/** The subscription's key material, rejected here if it is unusable */
const subscriptionKeys = traced("push.subscriptionKeys")(function* (
	subscription: PushSubscriptionRow,
) {
	return {
		clientPublicKey: yield* decodeFixedLength(
			"p256dh",
			subscription.p256dh,
			P256_PUBLIC_KEY_BYTES,
		),
		authSecret: yield* decodeFixedLength(
			"authSecret",
			subscription.authSecret,
			AUTH_SECRET_BYTES,
		),
	};
});

const buildHeaders = traced("push.buildHeaders")(function* (
	delivery: PushDelivery,
	endpoint: URL,
	signer: VapidSigner,
	payloadLength: number,
) {
	const headers = new Headers({
		// Section 6.4: the message is XML, encrypted with the aes128gcm coding
		"Content-Type": 'application/xml; charset="UTF-8"',
		"Content-Encoding": "aes128gcm",
		"Content-Length": String(payloadLength),
		TTL: String(TTL_SECONDS),
		// Lets the push service replace an undelivered message with a newer one
		// for the same resource. Safe because a push message only ever says
		// "this resource changed"; the newer one says it at least as well.
		Topic: delivery.topic,
		Urgency: delivery.urgency,
	});
	headers.set(
		"Authorization",
		yield* signer.authorizationFor(audienceFor(endpoint)),
	);
	return headers;
});

/** Encrypts the message body for one subscription */
const encryptFor = traced("push.encryptFor")(function* (
	subscription: PushSubscriptionRow,
	body: string,
) {
	const keys = yield* subscriptionKeys(subscription);
	return yield* encryptWebPushPayload({
		payload: utf8Bytes(body),
		clientPublicKey: keys.clientPublicKey,
		authSecret: keys.authSecret,
	});
});

/**
 * The outbound half of delivery, behind an interface so a test can capture
 * what would go on the wire - including the real ciphertext - without needing
 * a TLS-terminating push service to POST to.
 */
export interface PushTransportShape {
	readonly send: (
		endpoint: URL,
		headers: Headers,
		payload: CryptoBytes,
	) => Effect.Effect<DeliveryOutcome, InternalError, never>;
}

export class PushTransport extends Context.Service<
	PushTransport,
	PushTransportShape
>()("PushTransport") {}

/**
 * Encrypts, signs and hands one push message to the transport. The result says
 * what the worker should do with the subscription next.
 */
export const deliverPushMessage = traced("push.deliver")(function* (
	delivery: PushDelivery,
	signer: VapidSigner,
) {
	const payload = yield* encryptFor(delivery.subscription, delivery.body);
	const endpoint = new URL(delivery.subscription.pushResource);
	const transport = yield* PushTransport;
	return yield* transport.send(
		endpoint,
		yield* buildHeaders(delivery, endpoint, signer, payload.byteLength),
		payload,
	);
});

/**
 * The live transport: POSTs to the push resource, following redirects by hand
 * so every hop's host is checked before a connection is made.
 */
const sendOverHttp = traced("push.transport.send")(function* (
	startEndpoint: URL,
	headers: Headers,
	payload: CryptoBytes,
) {
	const config = yield* AppConfigService;
	let endpoint = startEndpoint;
	for (let hop = 0; ; hop++) {
		// Bound per iteration so the request closure cannot see a later hop's URL
		const target = endpoint;
		yield* assertHostAllowed(target.hostname);
		// The timeout is an AbortSignal rather than an Effect-level one so it
		// actually cancels the request: interrupting the fiber alone would
		// leave the socket open, holding a connection for as long as the push
		// service cared to stall.
		const response = yield* Effect.tryPromise({
			try: () =>
				fetch(target, {
					method: "POST",
					headers,
					body: payload,
					redirect: "manual",
					signal: AbortSignal.timeout(config.push.deliveryTimeoutMs),
				}),
			catch: (e) => new InternalError({ cause: e }),
		});

		if (!isRedirect(response.status)) {
			// The body carries nothing a push server needs; releasing it keeps
			// the connection from being held open
			yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve());
			return classify(response.status);
		}

		const location = response.headers.get("location");
		if (location === null || hop >= config.push.maxRedirects) {
			return {
				kind: "retry",
				reason:
					location === null
						? "redirect with no Location"
						: "too many redirects",
			} satisfies DeliveryOutcome;
		}
		const next = URL.parse(location, target);
		if (next === null || next.protocol !== "https:") {
			return {
				kind: "retry",
				reason: "redirect to an unusable URL",
			} satisfies DeliveryOutcome;
		}
		endpoint = next;
	}
});

export const PushTransportLive = Layer.effect(
	PushTransport,
	Effect.gen(function* () {
		const config = yield* AppConfigService;
		const guard = yield* NetworkGuardService;
		return {
			send: (endpoint: URL, headers: Headers, payload: CryptoBytes) =>
				sendOverHttp(endpoint, headers, payload).pipe(
					Effect.provideService(AppConfigService, config),
					Effect.provideService(NetworkGuardService, guard),
				),
		};
	}),
);
