// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// HTMX request detection
// ---------------------------------------------------------------------------

export const isHtmxRequest = (headers: Headers): boolean =>
	headers.get("HX-Request") === "true";
