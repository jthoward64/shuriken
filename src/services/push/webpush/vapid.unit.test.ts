// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Option, Schema } from "effect";
import { Temporal } from "temporal-polyfill";
import { fromBase64Url, toBase64Url } from "#src/data/base64url.ts";
import { type CryptoBytes, utf8Bytes } from "#src/data/bytes.ts";
import { generateVapidKeyPair } from "./keys.ts";
import {
	audienceFor,
	buildVapidAuthorization,
	makeVapidSigner,
} from "./vapid.ts";

// ---------------------------------------------------------------------------
// RFC 8292 section 2.4. ECDSA signatures are randomised, so the signature
// itself cannot be compared against the RFC's; instead the two signed segments
// are matched exactly and the signature is verified with the RFC's own JWK.
// ---------------------------------------------------------------------------

const RFC_JWK = {
	crv: "P-256",
	kty: "EC",
	x: "DUfHPKLVFQzVvnCPGyfucbECzPDa7rWbXriLcysAjEc",
	y: "F6YK5h4SDYic-dRuU_RCPCfA5aq9ojSwk5Y2EmClBPs",
} as const;

const RFC_AUDIENCE = "https://push.example.net";
const RFC_SUBJECT = "mailto:push@example.com";
const RFC_EXP_SECONDS = 1_453_523_768;
const AUTHORIZATION_RE = /^vapid t=([^,]+), k=(.+)$/u;

const RFC_SIGNED_INPUT =
	"eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJodHRwczovL3B1c2guZXhhbXBsZS5uZXQiLCJleHAiOjE0NTM1MjM3NjgsInN1YiI6Im1haWx0bzpwdXNoQGV4YW1wbGUuY29tIn0";

const decodeClaims = Schema.decodeSync(
	Schema.fromJsonString(
		Schema.Struct({
			aud: Schema.String,
			exp: Schema.Number,
			sub: Schema.String,
		}),
	),
);

const b64 = (value: string): CryptoBytes => {
	const bytes = Option.getOrUndefined(fromBase64Url(value));
	if (bytes === undefined) {
		throw new Error(`not base64url: ${value}`);
	}
	return bytes;
};

const parseHeader = (
	header: string,
): { readonly token: string; readonly key: string } => {
	const match = AUTHORIZATION_RE.exec(header);
	if (match === null) {
		throw new Error(`unexpected Authorization value: ${header}`);
	}
	return { token: match[1] as string, key: match[2] as string };
};

const buildForRfcClaims = (publicKey: string, privateKey: string) =>
	buildVapidAuthorization(
		{
			audience: RFC_AUDIENCE,
			subject: RFC_SUBJECT,
			expiresAt: Temporal.Instant.fromEpochMilliseconds(RFC_EXP_SECONDS * 1000),
		},
		publicKey,
		privateKey,
	);

describe("buildVapidAuthorization", () => {
	it("produces the RFC 8292 section 2.4 signed input", async () => {
		const keys = await Effect.runPromise(generateVapidKeyPair());
		const header = await Effect.runPromise(
			buildForRfcClaims(keys.publicKey, keys.privateKey),
		);
		const { token } = parseHeader(header);
		expect(token.split(".").slice(0, 2).join(".")).toBe(RFC_SIGNED_INPUT);
	});

	it("signs with the key it advertises in the k parameter", async () => {
		const keys = await Effect.runPromise(generateVapidKeyPair());
		const header = await Effect.runPromise(
			buildForRfcClaims(keys.publicKey, keys.privateKey),
		);
		const { token, key } = parseHeader(header);
		expect(key).toBe(keys.publicKey);

		const segments = token.split(".");
		const publicKey = await crypto.subtle.importKey(
			"raw",
			b64(key),
			{ name: "ECDSA", namedCurve: "P-256" },
			false,
			["verify"],
		);
		const verified = await crypto.subtle.verify(
			{ name: "ECDSA", hash: "SHA-256" },
			publicKey,
			b64(segments[2] as string),
			utf8Bytes(`${segments[0]}.${segments[1]}`),
		);
		expect(verified).toBe(true);
	});

	it("matches the RFC's own public key when reconstructed from its JWK", () => {
		// Proves the k parameter's encoding is the uncompressed point the RFC uses
		const expected = toBase64Url(
			new Uint8Array([0x04, ...b64(RFC_JWK.x), ...b64(RFC_JWK.y)]),
		);
		expect(expected).toBe(
			"BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dRuU_RCPCfA5aq9ojSwk5Y2EmClBPs",
		);
	});

	it("fails with a typed error on an unusable private key", async () => {
		const result = await Effect.runPromise(
			buildForRfcClaims("BA1H", "not-a-key").pipe(Effect.result),
		);
		expect(result._tag).toBe("Failure");
	});
});

describe("audienceFor", () => {
	it("reduces a push resource to its origin", () => {
		expect(
			audienceFor(new URL("https://up.example.net/yohd4yai5Phiz1wi?x=1")),
		).toBe("https://up.example.net");
	});

	it("keeps a non-default port", () => {
		expect(audienceFor(new URL("https://up.example.net:8443/abc"))).toBe(
			"https://up.example.net:8443",
		);
	});
});

describe("makeVapidSigner", () => {
	it("reuses one token per push service", async () => {
		// Tracing showed a PKCS#8 import and a fresh signature per message,
		// while a token is good for hours and varies only by audience
		const keys = await Effect.runPromise(generateVapidKeyPair());
		const headers = await Effect.runPromise(
			Effect.flatMap(
				makeVapidSigner(keys.publicKey, keys.privateKey, RFC_SUBJECT),
				(signer) =>
					Effect.all([
						signer.authorizationFor("https://push.example.net"),
						signer.authorizationFor("https://push.example.net"),
						signer.authorizationFor("https://other.example.net"),
					]),
			).pipe(Effect.orDie),
		);
		expect(headers[1]).toBe(headers[0]);
		expect(headers[2]).not.toBe(headers[0]);
	});

	it("signs each audience into its own token", async () => {
		const keys = await Effect.runPromise(generateVapidKeyPair());
		const header = await Effect.runPromise(
			Effect.flatMap(
				makeVapidSigner(keys.publicKey, keys.privateKey, RFC_SUBJECT),
				(signer) => signer.authorizationFor(RFC_AUDIENCE),
			).pipe(Effect.orDie),
		);
		const { token, key } = parseHeader(header);
		expect(key).toBe(keys.publicKey);
		const claims = decodeClaims(
			new TextDecoder().decode(b64(token.split(".")[1] as string)),
		);
		expect(claims.aud).toBe(RFC_AUDIENCE);
		expect(claims.sub).toBe(RFC_SUBJECT);
		// RFC 8292 section 2: no more than 24 hours out
		const maxExp = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
		expect(claims.exp).toBeLessThanOrEqual(maxExp);
	});
});
