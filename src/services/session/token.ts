// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Opaque-token helpers for sessions.
//
// `generateSessionToken` mints a 256-bit URL-safe random token (the cookie
// value). `sha256Hex` derives the stored lookup key. Both use Web Crypto so the
// same code runs under Deno, Node, and Bun.
// ---------------------------------------------------------------------------

import { randomBase64Url } from "#src/data/base64url.ts";

const SESSION_TOKEN_BYTES = 32;
const HEX_RADIX = 16;
const HEX_BYTE_WIDTH = 2;

export const generateSessionToken = (): string =>
	randomBase64Url(SESSION_TOKEN_BYTES);

/** Hex-encoded SHA-256 of `value` (for the session token-hash lookup key). */
export const sha256Hex = async (value: string): Promise<string> => {
	const data = new TextEncoder().encode(value);
	const digest = await crypto.subtle.digest("SHA-256", data);
	return Array.from(new Uint8Array(digest))
		.map((b) => b.toString(HEX_RADIX).padStart(HEX_BYTE_WIDTH, "0"))
		.join("");
};
