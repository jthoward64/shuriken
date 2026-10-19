// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Option } from "effect";
import { fromBase64Url, toBase64Url } from "#src/data/base64url.ts";
import {
	type CryptoBytes,
	concatBytes,
	copyBytes,
	sliceBytes,
	utf8Bytes,
} from "#src/data/bytes.ts";
import { encryptWebPushPayload } from "./encrypt.ts";

// ---------------------------------------------------------------------------
// RFC 8291 section 5 and Appendix A. Every value below is quoted from the RFC,
// with the presentation line wrapping removed.
//
// The salt and the application server keypair are injected so the output is
// reproducible; in production both are freshly random per message.
// ---------------------------------------------------------------------------

const PLAINTEXT = "When I grow up, I want to be a watermelon";

const AUTH_SECRET = "BTBZMqHH6r4Tts7J_aSIgg";
const UA_PUBLIC =
	"BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const UA_PRIVATE = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94";
const AS_PUBLIC =
	"BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const AS_PRIVATE = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
const SALT = "DGv6ra1nlYgDCS1FRnbzlw";

const EXPECTED_BODY =
	"DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";

const b64 = (value: string): CryptoBytes => {
	const bytes = Option.getOrUndefined(fromBase64Url(value));
	if (bytes === undefined) {
		throw new Error(`test vector is not base64url: ${value}`);
	}
	return bytes;
};

/** Rebuilds a P-256 keypair from the RFC's raw scalar and point */
const importVectorKeyPair = async (
	publicKey: string,
	privateKey: string,
): Promise<CryptoKeyPair> => {
	const point = b64(publicKey);
	const coordinateBytes = 32;
	const jwk = {
		kty: "EC",
		crv: "P-256",
		x: toBase64Url(point.slice(1, 1 + coordinateBytes)),
		y: toBase64Url(point.slice(1 + coordinateBytes)),
		d: privateKey,
		ext: true,
	};
	const algorithm = { name: "ECDH", namedCurve: "P-256" } as const;
	const [pub, priv] = await Promise.all([
		crypto.subtle.importKey(
			"jwk",
			{ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true },
			algorithm,
			true,
			[],
		),
		crypto.subtle.importKey("jwk", jwk, algorithm, true, ["deriveBits"]),
	]);
	return { publicKey: pub, privateKey: priv };
};

/** The user agent's half of RFC 8291, used to prove the payload decrypts */
const decrypt = async (
	body: CryptoBytes,
	uaPublic: string,
	uaPrivate: string,
	authSecret: CryptoBytes,
): Promise<string> => {
	const saltLength = 16;
	const recordSizeLength = 4;
	const idLengthOffset = saltLength + recordSizeLength;
	// A well-formed aes128gcm header always carries this length byte
	const keyIdLength = body[idLengthOffset] ?? 0;
	const keyIdStart = idLengthOffset + 1;
	const salt = sliceBytes(body, 0, saltLength);
	const asPublic = sliceBytes(body, keyIdStart, keyIdStart + keyIdLength);
	const record = body.slice(keyIdStart + keyIdLength);

	const ua = await importVectorKeyPair(uaPublic, uaPrivate);
	const asKey = await crypto.subtle.importKey(
		"raw",
		asPublic,
		{ name: "ECDH", namedCurve: "P-256" },
		true,
		[],
	);
	const ecdhBits = await crypto.subtle.deriveBits(
		{ name: "ECDH", public: asKey },
		ua.privateKey,
		256,
	);

	const expand = async (
		keyMaterial: ArrayBuffer | CryptoBytes,
		hkdfSalt: CryptoBytes,
		info: CryptoBytes,
		lengthBytes: number,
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
					lengthBytes * 8,
				),
			),
		);
	};

	const keyInfo = concatBytes(
		utf8Bytes("WebPush: info\0"),
		b64(uaPublic),
		asPublic,
	);
	const ikm = await expand(ecdhBits, authSecret, keyInfo, 32);
	const cek = await expand(
		ikm,
		salt,
		utf8Bytes("Content-Encoding: aes128gcm\0"),
		16,
	);
	const nonce = await expand(
		ikm,
		salt,
		utf8Bytes("Content-Encoding: nonce\0"),
		12,
	);
	const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, [
		"decrypt",
	]);
	const opened = new Uint8Array(
		await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: nonce, tagLength: 128 },
			aes,
			record,
		),
	);
	// Strip the RFC 8188 padding delimiter
	return new TextDecoder().decode(opened.slice(0, -1));
};

describe("encryptWebPushPayload", () => {
	it("reproduces the RFC 8291 section 5 vector byte for byte", async () => {
		const serverKeyPair = await importVectorKeyPair(AS_PUBLIC, AS_PRIVATE);
		const body = await Effect.runPromise(
			encryptWebPushPayload({
				payload: utf8Bytes(PLAINTEXT),
				clientPublicKey: b64(UA_PUBLIC),
				authSecret: b64(AUTH_SECRET),
				salt: b64(SALT),
				serverKeyPair,
			}),
		);
		expect(toBase64Url(body)).toBe(EXPECTED_BODY);
	});

	it("round-trips a payload a client can decrypt with its own keys", async () => {
		const body = await Effect.runPromise(
			encryptWebPushPayload({
				payload: utf8Bytes("<push-message/>"),
				clientPublicKey: b64(UA_PUBLIC),
				authSecret: b64(AUTH_SECRET),
			}),
		);
		expect(await decrypt(body, UA_PUBLIC, UA_PRIVATE, b64(AUTH_SECRET))).toBe(
			"<push-message/>",
		);
	});

	it("uses fresh key material for every message", async () => {
		const sameInput = {
			payload: utf8Bytes("same"),
			clientPublicKey: b64(UA_PUBLIC),
			authSecret: b64(AUTH_SECRET),
		};
		const first = await Effect.runPromise(encryptWebPushPayload(sameInput));
		const second = await Effect.runPromise(encryptWebPushPayload(sameInput));
		expect(toBase64Url(first)).not.toBe(toBase64Url(second));
	});

	it("fails with a typed error when the subscription key is not a P-256 point", async () => {
		const result = await Effect.runPromise(
			encryptWebPushPayload({
				payload: utf8Bytes("x"),
				clientPublicKey: concatBytes(Uint8Array.of(1, 2, 3)),
				authSecret: b64(AUTH_SECRET),
			}).pipe(Effect.result),
		);
		expect(result._tag).toBe("Failure");
	});
});
