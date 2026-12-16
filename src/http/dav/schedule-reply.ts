// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

/** Whether `Schedule-Reply: F` asks for no REPLY (RFC 6638 §8.1); T, absent or unrecognised all send it */
export const suppressesReply = (headers: Headers): boolean =>
	headers.get("Schedule-Reply")?.trim().toUpperCase() === "F";
