// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Test doubles for the push delivery path.
//
// `capturingTransport` stands in for the socket: the live transport POSTs over
// TLS, which a test cannot stand up, and a push resource must be https. What
// it captures is the real thing - the same ciphertext, headers and endpoint
// the live transport would have sent - so `decryptPushBody` can read the push
// message back with a subscription key the test owns.
//
// The socket itself is covered separately, against a real listener, in
// src/services/push/transport.integration.test.ts.
// ---------------------------------------------------------------------------

import { Effect, Layer } from "effect";
import {
	type CryptoBytes,
	concatBytes,
	copyBytes,
	randomBytes,
	sliceBytes,
	utf8Bytes,
} from "#src/data/bytes.ts";
import {
	type DeliveryOutcome,
	PushTransport,
} from "#src/services/push/delivery.ts";

// RFC 8188 section 2.1 header layout and RFC 8291 key sizes
const SALT_BYTES = 16;
const RECORD_SIZE_FIELD_BYTES = 4;
const IKM_BYTES = 32;
const CEK_BYTES = 16;
const NONCE_BYTES = 12;
const AES_TAG_BITS = 128;
const ECDH_SECRET_BITS = 256;
const BITS_PER_BYTE = 8;
const AUTH_SECRET_BYTES = 16;

export interface Captured {
	readonly endpoint: URL;
	readonly headers: Headers;
	readonly body: CryptoBytes;
}

/**
 * A transport that records what would have gone on the wire. The live one
 * POSTs over TLS, which a test cannot stand up, but everything worth asserting
 * here - the merge, the recipient set, the ciphertext and the headers - is
 * decided before the socket.
 */
export const capturingTransport = (
	captured: Array<Captured>,
	outcome: DeliveryOutcome = { kind: "delivered" },
) =>
	Layer.succeed(PushTransport, {
		send: (endpoint: URL, headers: Headers, body: CryptoBytes) =>
			Effect.sync(() => {
				captured.push({ endpoint, headers, body });
				return outcome;
			}),
	});

/** The user agent half of RFC 8291, so the test can read what it received */
export const decryptPushBody = async (
	body: CryptoBytes,
	clientPrivate: CryptoKey,
	clientPublic: CryptoBytes,
	authSecret: CryptoBytes,
): Promise<string> => {
	const keyIdOffset = SALT_BYTES + RECORD_SIZE_FIELD_BYTES;
	// A well-formed aes128gcm header always carries this length byte
	const keyIdLength = body[keyIdOffset] ?? 0;
	const salt = sliceBytes(body, 0, SALT_BYTES);
	const serverPublic = sliceBytes(
		body,
		keyIdOffset + 1,
		keyIdOffset + 1 + keyIdLength,
	);
	const record = body.slice(keyIdOffset + 1 + keyIdLength);

	const serverKey = await crypto.subtle.importKey(
		"raw",
		serverPublic,
		{ name: "ECDH", namedCurve: "P-256" },
		true,
		[],
	);
	const shared = await crypto.subtle.deriveBits(
		{ name: "ECDH", public: serverKey },
		clientPrivate,
		ECDH_SECRET_BITS,
	);
	const expand = async (
		keyMaterial: ArrayBuffer | CryptoBytes,
		hkdfSalt: CryptoBytes,
		info: CryptoBytes,
		length: number,
	): Promise<CryptoBytes> => {
		const key = await crypto.subtle.importKey(
			"raw",
			keyMaterial,
			"HKDF",
			false,
			["deriveBits"],
		);
		return copyBytes(
			new Uint8Array(
				await crypto.subtle.deriveBits(
					{ name: "HKDF", hash: "SHA-256", salt: hkdfSalt, info },
					key,
					length * BITS_PER_BYTE,
				),
			),
		);
	};
	const ikm = await expand(
		shared,
		authSecret,
		concatBytes(utf8Bytes("WebPush: info\0"), clientPublic, serverPublic),
		IKM_BYTES,
	);
	const cek = await expand(
		ikm,
		salt,
		utf8Bytes("Content-Encoding: aes128gcm\0"),
		CEK_BYTES,
	);
	const nonce = await expand(
		ikm,
		salt,
		utf8Bytes("Content-Encoding: nonce\0"),
		NONCE_BYTES,
	);
	const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, [
		"decrypt",
	]);
	const opened = new Uint8Array(
		await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: nonce, tagLength: AES_TAG_BITS },
			aes,
			record,
		),
	);
	return new TextDecoder().decode(opened.slice(0, -1));
};

export const makeClientKeys = async () => {
	const pair: CryptoKeyPair = await crypto.subtle.generateKey(
		{ name: "ECDH", namedCurve: "P-256" },
		true,
		["deriveBits"],
	);
	const raw = copyBytes(
		new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
	);
	const authSecret = randomBytes(AUTH_SECRET_BYTES);
	return { pair, raw, authSecret };
};
