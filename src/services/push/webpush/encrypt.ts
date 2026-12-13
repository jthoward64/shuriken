// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Message Encryption for Web Push (RFC 8291) over the "aes128gcm" content
// coding (RFC 8188).
//
// The server is the application server: it generates an ephemeral P-256
// keypair per message, agrees a secret with the client's subscription key,
// and mixes in the client's auth secret before deriving the content
// encryption key. A push message is always a single record, so the record
// sequence number is zero and the nonce needs no exclusive-or (RFC 8291
// section 3.4).
//
// Built on Web Crypto's HKDF rather than hand-rolled HMAC. The three
// derivations below are exactly the three HKDF invocations that section 3.4
// spells out in expanded form.
// ---------------------------------------------------------------------------

import type { Effect } from "effect";
import {
	allocBytes,
	type CryptoBytes,
	concatBytes,
	randomBytes,
	utf8Bytes,
} from "#src/data/bytes.ts";
import { traced } from "#src/observability/traced.ts";
import type { PushCryptoError } from "#src/services/push/errors.ts";
import {
	exportPublicKeyRaw,
	generateEphemeralKeyPair,
	importSubscriptionPublicKey,
} from "./keys.ts";
import { tryCrypto } from "./try-crypto.ts";

/** RFC 8188 section 2.1: the salt in the content coding header */
const SALT_BYTES = 16;
const CEK_BYTES = 16;
const NONCE_BYTES = 12;
const IKM_BYTES = 32;
const AES_TAG_BITS = 128;
const RECORD_SIZE_FIELD_BYTES = 4;
const BITS_PER_BYTE = 8;
/** A P-256 ECDH agreement yields a 32-byte shared secret */
const ECDH_SECRET_BITS = 256;

/**
 * RFC 8188 record size. A push message is one record, so this only has to
 * exceed the payload plus its delimiter and tag; 4096 is the value the RFC
 * 8291 example uses and comfortably covers a push-message document.
 */
const RECORD_SIZE = 4096;

/** RFC 8188 section 2: the last (here, only) record's padding delimiter */
const LAST_RECORD_DELIMITER = 0x02;

const KEY_INFO_PREFIX = utf8Bytes("WebPush: info\0");
const CEK_INFO = utf8Bytes("Content-Encoding: aes128gcm\0");
const NONCE_INFO = utf8Bytes("Content-Encoding: nonce\0");

interface HkdfInput {
	readonly operation: string;
	readonly ikm: CryptoBytes;
	readonly salt: CryptoBytes;
	readonly info: CryptoBytes;
	readonly lengthBytes: number;
}

/** One HKDF-Extract-then-Expand, the unit RFC 8291 section 3.4 is built from */
const hkdf = ({
	operation,
	ikm,
	salt,
	info,
	lengthBytes,
}: HkdfInput): Effect.Effect<CryptoBytes, PushCryptoError> =>
	tryCrypto(operation, async () => {
		const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, [
			"deriveBits",
		]);
		const bits = await crypto.subtle.deriveBits(
			{ name: "HKDF", hash: "SHA-256", salt, info },
			key,
			lengthBytes * BITS_PER_BYTE,
		);
		return new Uint8Array(bits);
	});

export interface WebPushEncryptionInput {
	readonly payload: CryptoBytes;
	/** The client's `p256dh` subscription key, as an uncompressed point */
	readonly clientPublicKey: CryptoBytes;
	/** The client's `auth-secret` */
	readonly authSecret: CryptoBytes;
	/**
	 * Fixed salt and server keypair, for reproducing the RFC 8291 section 5
	 * test vector. Production callers omit both and get fresh random values,
	 * which is what makes each message's key material unique.
	 */
	readonly salt?: CryptoBytes;
	readonly serverKeyPair?: CryptoKeyPair;
}

/**
 * Encrypts a push message body. The result is a complete "aes128gcm" body:
 * the RFC 8188 header (salt, record size, server public key) followed by the
 * single encrypted record, ready to POST to the push resource.
 */
export const encryptWebPushPayload = traced("push.encrypt")(function* (
	input: WebPushEncryptionInput,
) {
	const salt = input.salt ?? randomBytes(SALT_BYTES);
	const serverKeyPair =
		input.serverKeyPair ?? (yield* generateEphemeralKeyPair());
	const serverPublicKey = yield* exportPublicKeyRaw(serverKeyPair.publicKey);
	const clientKey = yield* importSubscriptionPublicKey(input.clientPublicKey);

	const ecdhSecret = yield* tryCrypto("deriveEcdhSecret", async () => {
		const bits = await crypto.subtle.deriveBits(
			{ name: "ECDH", public: clientKey },
			serverKeyPair.privateKey,
			ECDH_SECRET_BITS,
		);
		return new Uint8Array(bits);
	});

	// Section 3.3: bind the agreed secret to both public keys and the auth
	// secret, so a push service that swapped a key cannot derive the CEK
	const keyInfo = concatBytes(
		KEY_INFO_PREFIX,
		input.clientPublicKey,
		serverPublicKey,
	);
	const ikm = yield* hkdf({
		operation: "deriveIkm",
		ikm: ecdhSecret,
		salt: input.authSecret,
		info: keyInfo,
		lengthBytes: IKM_BYTES,
	});

	const cek = yield* hkdf({
		operation: "deriveCek",
		ikm,
		salt,
		info: CEK_INFO,
		lengthBytes: CEK_BYTES,
	});
	const nonce = yield* hkdf({
		operation: "deriveNonce",
		ikm,
		salt,
		info: NONCE_INFO,
		lengthBytes: NONCE_BYTES,
	});

	const record = yield* tryCrypto("encryptRecord", async () => {
		const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, [
			"encrypt",
		]);
		const sealed = await crypto.subtle.encrypt(
			{ name: "AES-GCM", iv: nonce, tagLength: AES_TAG_BITS },
			key,
			concatBytes(input.payload, Uint8Array.of(LAST_RECORD_DELIMITER)),
		);
		return new Uint8Array(sealed);
	});

	// RFC 8188 section 2.1 header: salt | record size | key id length | key id
	const recordSize = allocBytes(RECORD_SIZE_FIELD_BYTES);
	new DataView(recordSize.buffer).setUint32(0, RECORD_SIZE, false);

	return concatBytes(
		salt,
		recordSize,
		Uint8Array.of(serverPublicKey.length),
		serverPublicKey,
		record,
	);
});
