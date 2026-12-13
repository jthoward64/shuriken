// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { UuidString } from "#src/domain/ids.ts";

const UUID_BYTES = 16;
const TIMESTAMP_BYTES = 6;
const VERSION_BYTE = 6;
const VARIANT_BYTE = 8;
const VERSION_7 = 0x70;
const VARIANT_RFC = 0x80;
const NIBBLE_VALUES = 16;
const SIX_BIT_VALUES = 64;
const BYTE_VALUES = 256;
const HEX_RADIX = 16;
// Ends of the 8-4-4-4 hex groups before the final 12
const TIME_LOW_END = 8;
const TIME_MID_END = 12;
const VERSION_END = 16;
const VARIANT_END = 20;

/** A UUIDv7 (RFC 9562 section 5.7) for `epochMs`, the same shape as Postgres's `uuidv7()` */
export const uuidv7At = (epochMs: number): UuidString => {
	const bytes = crypto.getRandomValues(new Uint8Array(UUID_BYTES));
	let ms = epochMs;
	for (let i = TIMESTAMP_BYTES - 1; i >= 0; i--) {
		bytes[i] = ms % BYTE_VALUES;
		ms = Math.floor(ms / BYTE_VALUES);
	}
	bytes[VERSION_BYTE] =
		VERSION_7 + ((bytes[VERSION_BYTE] ?? 0) % NIBBLE_VALUES);
	bytes[VARIANT_BYTE] =
		VARIANT_RFC + ((bytes[VARIANT_BYTE] ?? 0) % SIX_BIT_VALUES);
	let hex = "";
	for (const byte of bytes) {
		hex += byte.toString(HEX_RADIX).padStart(2, "0");
	}
	return `${hex.slice(0, TIME_LOW_END)}-${hex.slice(TIME_LOW_END, TIME_MID_END)}-${hex.slice(TIME_MID_END, VERSION_END)}-${hex.slice(VERSION_END, VARIANT_END)}-${hex.slice(VARIANT_END)}`;
};
