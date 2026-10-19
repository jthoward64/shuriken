// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect } from "effect";
import { decodeVCard, encodeVCard } from "#src/data/vcard/codec.ts";
import { downgradeToV3 } from "#src/data/vcard/downgrade-v3.ts";
import { upgradeToV4 } from "#src/data/vcard/upgrade-v4.ts";

const LINE_BREAK = /\r?\n/u;
const FOLD = /\r?\n[ \t]/gu;

/** Joins raw content lines into a CRLF-terminated vCard */
export const vcard = (...ls: Array<string>) => `${ls.join("\r\n")}\r\n`;

/** Unfolds before splitting, since a long parameter or base64 payload is always folded */
export const lines = (out: string): Array<string> =>
	out
		.replace(FOLD, "")
		.split(LINE_BREAK)
		.map((l) => l.trim())
		.filter((l) => l !== "");

/** Round-trips through the 4.0 upgrade, returning the encoded vCard */
export const upRaw = (text: string): Promise<string> =>
	Effect.runPromise(
		decodeVCard(text).pipe(
			Effect.map(upgradeToV4),
			Effect.flatMap(encodeVCard),
		),
	);

/** Round-trips through the 3.0 downgrade, returning the encoded vCard */
export const downRaw = (text: string): Promise<string> =>
	Effect.runPromise(
		decodeVCard(text).pipe(
			Effect.map(downgradeToV3),
			Effect.flatMap(encodeVCard),
		),
	);

export const up = (text: string): Promise<Array<string>> =>
	upRaw(text).then(lines);

export const down = (text: string): Promise<Array<string>> =>
	downRaw(text).then(lines);
