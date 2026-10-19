// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// generateShareToken — 32-char URL-safe random string (24 bytes → base64url).
//
// Generated client-side at insert/regenerate time. Pure: deterministic only
// in its output shape, not its value. Uses Web Crypto so the same call works
// in Bun, Node, and Deno.
// ---------------------------------------------------------------------------

import { randomBase64Url } from "#src/data/base64url.ts";

const SHARE_TOKEN_BYTES = 24;

export const generateShareToken = (): string =>
	randomBase64Url(SHARE_TOKEN_BYTES);
