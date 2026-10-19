// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// base64url codec (RFC 4648 section 5), unpadded.
//
// The URL-safe alphabet with the `=` padding stripped, which is the form every
// opaque token in this codebase uses and the form Web Push carries its keys in
// (RFC 8291, RFC 8292). Built on `btoa`/`atob` so the same code runs under
// Deno, Node, and Bun.
// ---------------------------------------------------------------------------

import { Option } from "effect";
import { allocBytes, type CryptoBytes, randomBytes } from "./bytes.ts";

const BASE64URL_ALPHABET = /^[A-Za-z0-9_-]*$/u;
const TRAILING_PADDING = /[=]{1,2}$/u;
const PLUS = /\+/gu;
const SLASH = /\//gu;
const PADDING = /[=]/gu;
const MINUS = /-/gu;
const UNDERSCORE = /_/gu;

const BASE64_QUANTUM = 4;
const PAD_LENGTH_REMAINDER_INVALID = 1;

/** Encodes bytes as unpadded base64url */
export const toBase64Url = (bytes: Uint8Array): string => {
	let binary = "";
	for (const b of bytes) {
		binary += String.fromCharCode(b);
	}
	return btoa(binary)
		.replace(PLUS, "-")
		.replace(SLASH, "_")
		.replace(PADDING, "");
};

/**
 * Decodes base64url, with or without padding. `None` when the input is not
 * well-formed base64url, so callers parsing untrusted input (a client's
 * subscription keys) must handle the failure rather than catch a throw.
 *
 * The result is backed by an explicit `ArrayBuffer` because that is the only
 * shape Web Crypto's `BufferSource` accepts.
 */
export const fromBase64Url = (value: string): Option.Option<CryptoBytes> => {
	// Padding is optional on the way in, so drop it before validating the rest
	const unpadded = value.replace(TRAILING_PADDING, "");
	if (!BASE64URL_ALPHABET.test(unpadded)) {
		return Option.none();
	}
	// A quantum holds 2, 3 or 4 characters; one leftover character is never valid
	const remainder = unpadded.length % BASE64_QUANTUM;
	if (remainder === PAD_LENGTH_REMAINDER_INVALID) {
		return Option.none();
	}
	// Both failure modes of `atob` (bad alphabet, bad length) are excluded above
	const binary = atob(
		unpadded.replace(MINUS, "+").replace(UNDERSCORE, "/") +
			"=".repeat(remainder === 0 ? 0 : BASE64_QUANTUM - remainder),
	);
	const bytes = allocBytes(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return Option.some(bytes);
};

/** Mints `byteLength` cryptographically random bytes as unpadded base64url */
export const randomBase64Url = (byteLength: number): string =>
	toBase64Url(randomBytes(byteLength));
