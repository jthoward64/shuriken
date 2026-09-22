// ---------------------------------------------------------------------------
// P-256 key handling for Web Push.
//
// Two unrelated key roles share the curve and are deliberately kept apart
// here, because Web Crypto will not let one key do both jobs:
//   - the VAPID keypair (RFC 8292) signs JWTs, so it is an ECDSA key;
//   - the subscription keys (RFC 8291) do a key agreement, so they are ECDH.
//
// Everything crosses this module's boundary as base64url, which is the form
// both RFCs and the WebDAV-Push draft carry keys in.
// ---------------------------------------------------------------------------

import { Effect, Option } from "effect";
import { fromBase64Url, toBase64Url } from "#src/data/base64url.ts";
import type { CryptoBytes } from "#src/data/bytes.ts";
import { PushCryptoError } from "#src/services/push/errors.ts";

const P256 = { name: "ECDH", namedCurve: "P-256" } as const;
const P256_SIGN = { name: "ECDSA", namedCurve: "P-256" } as const;

/** Uncompressed point (X9.62): 0x04 followed by two 32-byte coordinates */
export const P256_PUBLIC_KEY_BYTES = 65;
/** RFC 8291 section 3.2: the authentication secret is 16 octets */
export const AUTH_SECRET_BYTES = 16;

const tryCrypto = <A>(
	operation: string,
	f: () => Promise<A>,
): Effect.Effect<A, PushCryptoError> =>
	Effect.tryPromise({
		try: f,
		catch: (cause) => new PushCryptoError({ operation, cause }),
	});

/** Decodes base64url, failing with a typed error rather than throwing */
export const decodeBase64UrlOrFail = (
	operation: string,
	value: string,
): Effect.Effect<CryptoBytes, PushCryptoError> =>
	Option.match(fromBase64Url(value), {
		onNone: () =>
			Effect.fail(
				new PushCryptoError({ operation, cause: "not valid base64url" }),
			),
		onSome: Effect.succeed,
	});

/**
 * Decodes a base64url value that must be exactly `expected` bytes long.
 * Both the encoding and the length come from an untrusted client, so both are
 * checked here rather than left to Web Crypto to reject later.
 */
export const decodeFixedLength = (
	operation: string,
	value: string,
	expected: number,
): Effect.Effect<CryptoBytes, PushCryptoError> =>
	fromBase64Url(value).pipe(
		Option.filter((decodedBytes) => decodedBytes.length === expected),
		Option.match({
			onNone: () =>
				Effect.fail(
					new PushCryptoError({
						operation,
						cause: `expected ${expected} base64url-encoded bytes`,
					}),
				),
			onSome: Effect.succeed,
		}),
	);

/** Imports a client's `p256dh` subscription key for key agreement */
export const importSubscriptionPublicKey = (
	raw: CryptoBytes,
): Effect.Effect<CryptoKey, PushCryptoError> =>
	tryCrypto("importSubscriptionPublicKey", () =>
		crypto.subtle.importKey("raw", raw, P256, true, []),
	);

/** A fresh ECDH keypair for one push message (RFC 8291 section 3.1) */
export const generateEphemeralKeyPair = (): Effect.Effect<
	CryptoKeyPair,
	PushCryptoError
> =>
	tryCrypto("generateEphemeralKeyPair", () =>
		crypto.subtle.generateKey(P256, true, ["deriveBits"]),
	);

/** Exports a public key as an uncompressed point */
export const exportPublicKeyRaw = (
	key: CryptoKey,
): Effect.Effect<CryptoBytes, PushCryptoError> =>
	tryCrypto("exportPublicKeyRaw", async () => {
		const raw = await crypto.subtle.exportKey("raw", key);
		return new Uint8Array(raw);
	});

// ---------------------------------------------------------------------------
// VAPID keypair (RFC 8292 section 2)
// ---------------------------------------------------------------------------

export interface VapidKeyPair {
	/** Uncompressed point, base64url — published in the `transports` property */
	readonly publicKey: string;
	/** PKCS#8, base64url */
	readonly privateKey: string;
}

/** Mints the server's VAPID keypair, used on first boot when none is stored */
export const generateVapidKeyPair = (): Effect.Effect<
	VapidKeyPair,
	PushCryptoError
> =>
	tryCrypto("generateVapidKeyPair", async () => {
		const pair = await crypto.subtle.generateKey(P256_SIGN, true, ["sign"]);
		const [raw, pkcs8] = await Promise.all([
			crypto.subtle.exportKey("raw", pair.publicKey),
			crypto.subtle.exportKey("pkcs8", pair.privateKey),
		]);
		return {
			publicKey: toBase64Url(new Uint8Array(raw)),
			privateKey: toBase64Url(new Uint8Array(pkcs8)),
		};
	});

/** Imports the stored VAPID private key for JWT signing */
export const importVapidPrivateKey = (
	privateKeyBase64Url: string,
): Effect.Effect<CryptoKey, PushCryptoError> =>
	decodeBase64UrlOrFail("importVapidPrivateKey", privateKeyBase64Url).pipe(
		Effect.flatMap((pkcs8) =>
			tryCrypto("importVapidPrivateKey", () =>
				crypto.subtle.importKey("pkcs8", pkcs8, P256_SIGN, false, ["sign"]),
			),
		),
	);
