// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Voluntary Application Server Identification (VAPID) for Web Push (RFC 8292).
//
// The server signs a short-lived ES256 JWT naming the push service it is
// talking to, and sends it alongside the public key the client used to create
// its restricted subscription. A push service can then tell that the message
// comes from the same server the subscription was bound to.
//
// A token depends only on the push service's origin and is good for hours, so
// `makeVapidSigner` imports the signing key once and keeps one token per
// origin. Tracing the delivery path showed the opposite - a PKCS#8 import and
// a fresh signature per message - dominating everything but the payload
// encryption, while a deployment only ever talks to a handful of push services.
//
// Web Crypto's ECDSA output is already the raw r||s pair that JWS wants, so no
// DER unwrapping is needed.
// ---------------------------------------------------------------------------

import { Effect, Schema } from "effect";
import { toBase64Url } from "#src/data/base64url.ts";
import { utf8Bytes } from "#src/data/bytes.ts";
import { traced } from "#src/observability/traced.ts";
import type { PushCryptoError } from "#src/services/push/errors.ts";
import { importVapidPrivateKey } from "./keys.ts";
import { tryCrypto } from "./try-crypto.ts";

const MS_PER_SECOND = 1000;

/**
 * RFC 8292 section 2: the token SHOULD expire within 24 hours. Held well
 * inside that so clock skew at the push service cannot reject a fresh token.
 */
const VAPID_TOKEN_LIFETIME_HOURS = 12;

/** Re-sign this long before expiry, so a cached token is never served stale */
const REFRESH_MARGIN_HOURS = 1;

// Field order is part of the signature, since the signed bytes are the
// serialized form, so both structs list their members in RFC 8292's order.
const JwtHeaderSchema = Schema.fromJsonString(
	Schema.Struct({ typ: Schema.String, alg: Schema.String }),
);

const JwtClaimsSchema = Schema.fromJsonString(
	Schema.Struct({
		aud: Schema.String,
		exp: Schema.Number,
		sub: Schema.String,
	}),
);

const encodeJwtHeader = Schema.encodeSync(JwtHeaderSchema);
const encodeJwtClaims = Schema.encodeSync(JwtClaimsSchema);

const JWT_HEADER = toBase64Url(
	utf8Bytes(encodeJwtHeader({ typ: "JWT", alg: "ES256" })),
);

const SIGN_ALGORITHM = { name: "ECDSA", hash: "SHA-256" } as const;

export interface VapidClaims {
	/** The push resource's origin, per RFC 8292 section 2 */
	readonly audience: string;
	/** Operator contact, a `mailto:` or `https:` URI */
	readonly subject: string;
	readonly expiresAt: Temporal.Instant;
}

/**
 * The `aud` claim is the origin of the push resource - scheme, host and any
 * non-default port, with no path - so one token cannot be replayed against a
 * different push service.
 */
export const audienceFor = (pushResource: URL): string => pushResource.origin;

/** Signs one JWT with an already-imported key */
const signToken = traced("push.vapid.sign")(function* (
	key: CryptoKey,
	claims: VapidClaims,
) {
	const payload = toBase64Url(
		utf8Bytes(
			encodeJwtClaims({
				aud: claims.audience,
				exp: Math.floor(claims.expiresAt.epochMilliseconds / MS_PER_SECOND),
				sub: claims.subject,
			}),
		),
	);
	const signingInput = `${JWT_HEADER}.${payload}`;
	const signature = yield* tryCrypto("signVapidJwt", async () => {
		const raw = await crypto.subtle.sign(
			SIGN_ALGORITHM,
			key,
			utf8Bytes(signingInput),
		);
		return new Uint8Array(raw);
	});
	return `${signingInput}.${toBase64Url(signature)}`;
});

/**
 * Builds the `Authorization` header value for a push request. The `k`
 * parameter carries the same public key the client used to create its
 * restricted subscription, so the push service can verify `t` against it.
 *
 * Imports the key on every call; delivery uses `makeVapidSigner` instead.
 */
export const buildVapidAuthorization = traced("push.vapid")(function* (
	claims: VapidClaims,
	publicKeyBase64Url: string,
	privateKeyBase64Url: string,
) {
	const key = yield* importVapidPrivateKey(privateKeyBase64Url);
	return `vapid t=${yield* signToken(key, claims)}, k=${publicKeyBase64Url}`;
});

export interface VapidSigner {
	/** The `Authorization` value for a push service, minted or reused */
	readonly authorizationFor: (
		audience: string,
	) => Effect.Effect<string, PushCryptoError>;
}

interface CachedToken {
	readonly header: string;
	readonly refreshAfter: Temporal.Instant;
}

/**
 * A signer that holds the imported key and one live token per push service.
 * Built once per process alongside the rest of the push key material.
 */
export const makeVapidSigner = traced("push.vapid.makeSigner")(function* (
	publicKeyBase64Url: string,
	privateKeyBase64Url: string,
	subject: string,
) {
	const key = yield* importVapidPrivateKey(privateKeyBase64Url);
	const cache = new Map<string, CachedToken>();

	const mint = traced("push.vapid.mint")(function* (audience: string) {
		const now = Temporal.Now.instant();
		const expiresAt = now.add({ hours: VAPID_TOKEN_LIFETIME_HOURS });
		const token = yield* signToken(key, { audience, subject, expiresAt });
		const header = `vapid t=${token}, k=${publicKeyBase64Url}`;
		cache.set(audience, {
			header,
			refreshAfter: expiresAt.subtract({ hours: REFRESH_MARGIN_HOURS }),
		});
		return header;
	});

	return {
		// Suspended so the cache is consulted when the effect runs, not when it is built
		authorizationFor: (audience: string) =>
			Effect.suspend(() => {
				const cached = cache.get(audience);
				return cached !== undefined &&
					Temporal.Instant.compare(
						Temporal.Now.instant(),
						cached.refreshAfter,
					) < 0
					? Effect.succeed(cached.header)
					: mint(audience);
			}),
	} satisfies VapidSigner;
});
