// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Option } from "effect";
import { Temporal } from "temporal-polyfill";
import type { ContentLineParam } from "./content-line.ts";
import type { IrParameter, IrValue } from "./ir.ts";

// ---------------------------------------------------------------------------
// Text escaping (RFC 5545 §3.3.11 / RFC 6350 §4)
//
// Both iCalendar and vCard share identical backslash-escape rules:
//   \\ ↔ \    \, ↔ ,    \; ↔ ;    \n/\N → newline (encode as \n)
// ---------------------------------------------------------------------------

export const unescapeText = (raw: string): string =>
	raw.replace(/\\(\\|,|;|[nN])/gu, (_, ch: string) => {
		if (ch === "n" || ch === "N") {
			return "\n";
		}
		return ch;
	});

export const escapeText = (value: string): string =>
	value
		.replace(/\\/gu, "\\\\")
		.replace(/,/gu, "\\,")
		.replace(/;/gu, "\\;")
		.replace(/\n/gu, "\\n");

/** A VALUE=TEXT override keeps a structured property's fields, since text is its declared type */
export const applyValueOverride = <T extends string>(
	defaultType: T,
	override: T | undefined,
): T =>
	override === undefined ||
	(defaultType === "STRUCTURED" && override === "TEXT")
		? defaultType
		: override;

/** Split at unescaped `;`, leaving each field's escapes intact */
const splitRawFields = (raw: string): ReadonlyArray<string> => {
	const fields: Array<string> = [];
	let current = "";
	let escaped = false;
	for (const ch of raw) {
		if (escaped) {
			current += ch;
			escaped = false;
		} else if (ch === "\\") {
			current += ch;
			escaped = true;
		} else if (ch === ";") {
			fields.push(current);
			current = "";
		} else {
			current += ch;
		}
	}
	fields.push(current);
	return fields;
};

/** A structured value's fields, each split at unescaped `,` into unescaped values (RFC 5545 §3.3.11, RFC 6350 §3.4) */
export const parseStructuredText = (
	raw: string,
): ReadonlyArray<ReadonlyArray<string>> =>
	splitRawFields(raw).map(parseTextList);

/** Unescaped text of a structured value: values joined by `,`, fields by `;` */
export const structuredText = (
	fields: ReadonlyArray<ReadonlyArray<string>>,
): string => fields.map((values) => values.join(",")).join(";");

/** Escape every value, joining a field's values with `,` and the fields with `;` */
export const serializeStructuredText = (
	fields: ReadonlyArray<ReadonlyArray<string>>,
): string => fields.map(serializeTextList).join(";");

/**
 * Split a TEXT value at unescaped commas and unescape each segment.
 * Used for TEXT_LIST properties (CATEGORIES, RESOURCES, NICKNAME, etc.).
 */
export const parseTextList = (raw: string): ReadonlyArray<string> => {
	const parts: Array<string> = [];
	let current = "";
	let escaped = false;
	for (const ch of raw) {
		if (escaped) {
			if (ch === "n" || ch === "N") {
				current += "\n";
			} else {
				current += ch;
			}
			escaped = false;
		} else if (ch === "\\") {
			escaped = true;
		} else if (ch === ",") {
			parts.push(current);
			current = "";
		} else {
			current += ch;
		}
	}
	parts.push(current);
	return parts;
};

/** Escape each item and join with "," for TEXT_LIST serialization. */
export const serializeTextList = (values: ReadonlyArray<string>): string =>
	values.map(escapeText).join(",");

// ---------------------------------------------------------------------------
// Date / time parsing helpers
// ---------------------------------------------------------------------------

const pad2 = (n: number): string => String(n).padStart(2, "0");
// biome-ignore lint/style/noMagicNumbers: Its fine, clear function for date padding. No need to define a constant
const pad4 = (n: number): string => String(n).padStart(4, "0");

// Regex for basic-format date "YYYYMMDD" or extended "YYYY-MM-DD"
const PLAIN_DATE_RE = /^(\d{4})-?(\d{2})-?(\d{2})$/u;

/**
 * Parse "YYYYMMDD" or "YYYY-MM-DD" → Temporal.PlainDate.
 * Throws a descriptive string on bad input.
 */
export const parsePlainDate = (raw: string): Temporal.PlainDate => {
	const m = PLAIN_DATE_RE.exec(raw);
	if (m === null) {
		throw new Error(`Invalid date value: "${raw}"`);
	}
	const year = Number.parseInt(m[1] as string, 10);
	const month = Number.parseInt(m[2] as string, 10);
	const day = Number.parseInt(m[3] as string, 10);
	return Temporal.PlainDate.from({ year, month, day });
};

// Regex for basic/extended datetime:
//   YYYYMMDDTHHMMSS[Z]           (basic, UTC)
//   YYYYMMDDTHHMMSS±HH[MM]       (basic, fixed offset — RFC 6350 §4.3.5)
//   YYYY-MM-DDTHH:MM:SS[Z/±...] (extended)
// Groups: 1=year, 2=month, 3=day, 4=hour, 5=minute, 6=second,
//         7=suffix: "Z", "+HH:?MM", or "-HH:?MM" (optional — absent means floating)
const DATE_TIME_RE =
	/^(\d{4})-?(\d{2})-?(\d{2})T(\d{2}):?(\d{2}):?(\d{2})(Z|[+-]\d{2}:?\d{2})?$/u;

// "+HHMM" has sign + 4 digits = 5 chars; "+HH:MM" has 6 chars (already normalized)
const OFFSET_NO_COLON_LEN = 5;
// Index of the colon position in "+HH:MM": sign (1) + 2 hour digits = 3
const OFFSET_COLON_POS = 3;

/**
 * Normalize a fixed-offset suffix to "+HH:MM" form (Temporal timezone ID format).
 * Input may be "+HH:MM" (already normalized) or "+HHMM" (no colon).
 */
const normalizeOffset = (offset: string): string =>
	offset.length === OFFSET_NO_COLON_LEN
		? `${offset.slice(0, OFFSET_COLON_POS)}:${offset.slice(OFFSET_COLON_POS)}`
		: offset;

/**
 * Parse a datetime string and optional TZID parameter into a typed IrValue.
 *
 * Accepted forms (both iCalendar and vCard):
 *   "YYYYMMDDTHHMMSS"              → PLAIN_DATE_TIME (floating)
 *   "YYYYMMDDTHHMMSSZ"             → DATE_TIME (UTC ZonedDateTime)
 *   "YYYYMMDDTHHMMSS±HHMM"        → DATE_TIME (fixed-offset ZonedDateTime, RFC 6350 §4.3.5)
 *   "YYYYMMDDTHHMMSS" + tzid param → DATE_TIME (named-tz ZonedDateTime)
 *   "YYYY-MM-DDTHH:MM:SS[Z/±...]" → same (extended form)
 */
export const parseDateTimeString = (
	raw: string,
	tzid: string | undefined,
):
	| { readonly type: "DATE_TIME"; readonly value: Temporal.ZonedDateTime }
	| {
			readonly type: "PLAIN_DATE_TIME";
			readonly value: Temporal.PlainDateTime;
	  } => {
	const m = DATE_TIME_RE.exec(raw);
	if (m === null) {
		throw new Error(`Invalid datetime value: "${raw}"`);
	}
	const year = Number.parseInt(m[1] as string, 10);
	const month = Number.parseInt(m[2] as string, 10);
	const day = Number.parseInt(m[3] as string, 10);
	const hour = Number.parseInt(m[4] as string, 10);
	const minute = Number.parseInt(m[5] as string, 10);
	const second = Number.parseInt(m[6] as string, 10);
	const suffix = m[7]; // "Z", "+HH:?MM", "-HH:?MM", or undefined

	const iso = `${pad4(year)}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;

	if (suffix === "Z") {
		return {
			type: "DATE_TIME",
			value: Temporal.ZonedDateTime.from(`${iso}+00:00[UTC]`),
		};
	}

	if (suffix !== undefined) {
		// Fixed numeric offset (+HH:MM or +HHMM)
		const normalized = normalizeOffset(suffix);
		return {
			type: "DATE_TIME",
			value: Temporal.ZonedDateTime.from(`${iso}${normalized}[${normalized}]`),
		};
	}

	if (tzid) {
		return {
			type: "DATE_TIME",
			value: Temporal.ZonedDateTime.from(`${iso}[${tzid}]`),
		};
	}

	return {
		type: "PLAIN_DATE_TIME",
		value: Temporal.PlainDateTime.from({
			year,
			month,
			day,
			hour,
			minute,
			second,
		}),
	};
};

// Both parsers throw on input they cannot type; lift them so the fallback to an
// opaque value is an explicit None rather than a caught exception
const tryParseDateTimeString = Option.liftThrowable(parseDateTimeString);
const tryParsePlainDate = Option.liftThrowable(parsePlainDate);

/**
 * Parse a vCard "date-and-or-time" value (RFC 6350 §4.3.4).
 *
 * Maps to the most specific IrValue type possible:
 *   Full date   → { type: "DATE", value: PlainDate }
 *   Full datetime → { type: "DATE_TIME" | "PLAIN_DATE_TIME", value: ... }
 *   Partial (--MMDD, --MM-DD, time-only, etc.) → { type: "DATE_AND_OR_TIME", value: raw }
 */
export const parseDateAndOrTime = (raw: string): IrValue => {
	const opaque: IrValue = { type: "DATE_AND_OR_TIME", value: raw };
	// Partial date: starts with "--"
	if (raw.startsWith("--")) {
		return opaque;
	}
	// Time-only: starts with "T"
	if (raw.startsWith("T")) {
		return opaque;
	}
	// Datetime: contains "T"
	if (raw.includes("T")) {
		return Option.getOrElse(
			tryParseDateTimeString(raw, undefined),
			() => opaque,
		);
	}
	// Attempt to parse as a full date (YYYYMMDD or YYYY-MM-DD); anything else
	// (year-month, etc.) has no typed form and stays opaque.
	return Option.getOrElse(
		Option.map(
			tryParsePlainDate(raw),
			(value): IrValue => ({ type: "DATE", value }),
		),
		() => opaque,
	);
};

// ---------------------------------------------------------------------------
// Date / time encoding helpers
// ---------------------------------------------------------------------------

/** Encode a PlainDate → "YYYYMMDD" (canonical basic format, no hyphens). */
export const formatPlainDate = (d: Temporal.PlainDate): string =>
	`${pad4(d.year)}${pad2(d.month)}${pad2(d.day)}`;

/**
 * Encode a ZonedDateTime:
 *   UTC timezone          → "YYYYMMDDTHHMMSSZ"
 *   Fixed-offset timezone → "YYYYMMDDTHHMMSS±HHMM" (offset inlined, colon stripped)
 *   Named timezone        → "YYYYMMDDTHHMMSS" (TZID param must be in IrProperty.parameters)
 */
export const formatZonedDateTime = (dt: Temporal.ZonedDateTime): string => {
	const d = `${pad4(dt.year)}${pad2(dt.month)}${pad2(dt.day)}`;
	const t = `T${pad2(dt.hour)}${pad2(dt.minute)}${pad2(dt.second)}`;
	const tzId = dt.timeZoneId;
	if (tzId === "UTC") {
		return `${d}${t}Z`;
	}
	if (tzId.startsWith("+") || tzId.startsWith("-")) {
		// Fixed-offset zone: inline the offset, stripping the colon (iCal/vCard format)
		return `${d}${t}${tzId.replace(":", "")}`;
	}
	return `${d}${t}`; // Named zone: TZID= param carries the zone
};

/** Encode a PlainDateTime → "YYYYMMDDTHHMMSS". */
export const formatPlainDateTime = (dt: Temporal.PlainDateTime): string => {
	const d = `${pad4(dt.year)}${pad2(dt.month)}${pad2(dt.day)}`;
	const t = `T${pad2(dt.hour)}${pad2(dt.minute)}${pad2(dt.second)}`;
	return `${d}${t}`;
};

// ---------------------------------------------------------------------------
// Parameter conversion
//
// ContentLineParam.values (ReadonlyArray<string>) ↔ IrParameter.value (string)
//
// The IrParameter stores the comma-joined value string, matching the single
// value column in dav_parameter. On encode we split back to restore the array.
// ---------------------------------------------------------------------------

/** ContentLineParam[] → IrParameter[]: join each param's values array with ",". */
export const paramsToIr = (
	params: ReadonlyArray<ContentLineParam>,
): ReadonlyArray<IrParameter> =>
	params.map((p) => ({ name: p.name, value: p.values.join(",") }));

/** IrParameter[] → ContentLineParam[]: split each value at "," to restore values. */
export const paramsFromIr = (
	params: ReadonlyArray<IrParameter>,
): ReadonlyArray<ContentLineParam> =>
	params.map((p) => ({
		name: p.name,
		values: p.value === "" ? [] : p.value.split(","),
	}));

// ---------------------------------------------------------------------------
// Parameter lookup helpers
// ---------------------------------------------------------------------------

/**
 * Return the first VALUE= param value from a content-line param list.
 * Matching is case-insensitive on the param name.
 */
export const getValueParam = (
	params: ReadonlyArray<ContentLineParam>,
): string | undefined => {
	const param = params.find((p) => p.name.toUpperCase() === "VALUE");
	return param?.values[0];
};

/**
 * Return the first TZID= param value from a content-line param list.
 * Matching is case-insensitive on the param name.
 */
export const getTzidParam = (
	params: ReadonlyArray<ContentLineParam>,
): string | undefined => {
	const param = params.find((p) => p.name.toUpperCase() === "TZID");
	return param?.values[0];
};
