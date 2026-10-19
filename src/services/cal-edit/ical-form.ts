// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
/** biome-ignore-all lint/style/noMagicNumbers: date/time padding widths and substring indices */
import { Match, Option } from "effect";
import { Temporal } from "temporal-polyfill";
import { parseZone } from "#src/data/icalendar/resolve-floating.ts";
import type { IrComponent, IrProperty } from "#src/data/ir.ts";
import type { RecurrenceFreq } from "./types.ts";

/** How a date-time is written: `""` floating, `"UTC"`, or a TZID kept verbatim */
export type TimeForm = string;

export const textOf = (p: IrProperty): string =>
	p.value.type === "TEXT" ||
	p.value.type === "URI" ||
	p.value.type === "CAL_ADDRESS"
		? p.value.value
		: "";

/** The text of the component's first property with this name, or "" */
export const propText = (c: IrComponent, name: string): string => {
	const p = c.properties.find((pp) => pp.name === name);
	return p === undefined ? "" : textOf(p);
};

export const textProp = (name: string, value: string): IrProperty => ({
	name,
	parameters: [],
	value: { type: "TEXT", value },
	isKnown: true,
});

export const isAllDayProp = (p: IrProperty): boolean =>
	p.parameters.some((pp) => pp.name === "VALUE" && pp.value === "DATE") ||
	p.value.type === "DATE";

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

const isoDate = (d: Temporal.PlainDate | Temporal.PlainDateTime): string =>
	`${pad(d.year, 4)}-${pad(d.month)}-${pad(d.day)}`;

// HTML datetime-local format: YYYY-MM-DDTHH:mm
const isoMinute = (dt: Temporal.PlainDateTime): string =>
	`${isoDate(dt)}T${pad(dt.hour)}:${pad(dt.minute)}`;

/** The value as the form shows it: wall time in the zone it was written in */
export const isoForProp = (p: IrProperty): string =>
	Match.value(p.value).pipe(
		Match.withReturnType<string>(),
		Match.discriminators("type")({
			DATE: (v) => v.value.toString(),
			PLAIN_DATE_TIME: (v) => isoMinute(v.value),
			DATE_TIME: (v) => isoMinute(v.value.toPlainDateTime()),
		}),
		Match.orElse(() => textOf(p)),
	);

/** The time form a date-time property was written in */
export const timeFormOf = (p: IrProperty): TimeForm =>
	p.value.type === "DATE_TIME"
		? (p.parameters.find((pp) => pp.name === "TZID")?.value ?? "UTC")
		: "";

const plainDateFrom = Option.liftThrowable((raw: string) =>
	Temporal.PlainDate.from(raw),
);

const plainDateTimeFrom = Option.liftThrowable((raw: string) =>
	Temporal.PlainDateTime.from(raw),
);

const parseDurationValue = Option.liftThrowable((raw: string) =>
	Temporal.Duration.from(raw),
);

// The zone a non-floating form resolves to, absent for floating or an unknown TZID
const zoneOfForm = (form: TimeForm): Option.Option<string> =>
	form === ""
		? Option.none()
		: form === "UTC"
			? Option.some("UTC")
			: parseZone(form);

/** Builds a DTSTART/DTEND/DUE property from a form value, written in `form` */
export const buildDateProp = (
	name: string,
	raw: string,
	allDay: boolean,
	form: TimeForm,
): Option.Option<IrProperty> => {
	if (raw === "") {
		return Option.none();
	}
	if (allDay) {
		return Option.map(plainDateFrom(raw), (d) => ({
			name,
			parameters: [{ name: "VALUE", value: "DATE" }],
			value: { type: "DATE" as const, value: d },
			isKnown: true,
		}));
	}
	return Option.map(plainDateTimeFrom(raw), (dt) =>
		Option.match(zoneOfForm(form), {
			// An unknown TZID falls back to floating rather than inventing an offset
			onNone: (): IrProperty => ({
				name,
				parameters: [],
				value: { type: "PLAIN_DATE_TIME", value: dt },
				isKnown: true,
			}),
			onSome: (zone): IrProperty => ({
				name,
				parameters: form === "UTC" ? [] : [{ name: "TZID", value: form }],
				value: { type: "DATE_TIME", value: dt.toZonedDateTime(zone) },
				isKnown: true,
			}),
		}),
	);
};

/** Whether two all-day or timed ends mean the same thing; a blank all-day end is the one day after the start (RFC 5545 section 3.6.1) */
export const sameEnd = (
	allDay: boolean,
	start: string,
	a: string,
	b: string,
): boolean => {
	if (a === b) {
		return true;
	}
	if (!allDay) {
		return false;
	}
	const oneDay = Option.getOrNull(
		Option.map(plainDateFrom(start), (d) => d.add({ days: 1 }).toString()),
	);
	return (a === "" ? oneDay : a) === (b === "" ? oneDay : b);
};

/** The end as the form shows it: DTEND/DUE, else DTSTART + DURATION */
export const endFromDuration = (
	start: IrProperty | undefined,
	duration: IrProperty | undefined,
): string => {
	if (start === undefined || duration?.value.type !== "DURATION") {
		return "";
	}
	const length = parseDurationValue(duration.value.value);
	return Option.getOrElse(
		Option.flatMap(length, (d) =>
			Match.value(start.value).pipe(
				Match.withReturnType<Option.Option<string>>(),
				Match.discriminators("type")({
					DATE: (v) => Option.some(v.value.add(d).toString()),
					PLAIN_DATE_TIME: (v) => Option.some(isoMinute(v.value.add(d))),
					DATE_TIME: (v) =>
						Option.some(isoMinute(v.value.add(d).toPlainDateTime())),
				}),
				Match.orElse(() => Option.none()),
			),
		),
		() => "",
	);
};

// ---------------------------------------------------------------------------
// RRULE
// ---------------------------------------------------------------------------

export interface RecurrenceFields {
	readonly recurrenceFreq: RecurrenceFreq;
	readonly recurrenceCount: string;
	readonly recurrenceUntil: string;
}

const FREQS: ReadonlySet<string> = new Set([
	"DAILY",
	"WEEKLY",
	"MONTHLY",
	"YEARLY",
]);

const ruleParts = (value: string): ReadonlyArray<readonly [string, string]> =>
	value
		.split(";")
		.filter((part) => part !== "")
		.map((part) => {
			const [k = "", v = ""] = part.split("=", 2);
			return [k.toUpperCase(), v] as const;
		});

// An UNTIL value as a form date, read in the anchor's zone so a UTC UNTIL does not land on the wrong day
const untilToFormDate = (
	raw: string,
	anchor: IrProperty | undefined,
): string => {
	const date = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
	if (!raw.endsWith("Z") || raw.length < 16) {
		return date;
	}
	const instant = `${date}T${raw.slice(9, 11)}:${raw.slice(11, 13)}:${raw.slice(13, 15)}Z`;
	const zone =
		anchor?.value.type === "DATE_TIME" ? anchor.value.value.timeZoneId : "UTC";
	return Option.getOrElse(
		Option.liftThrowable(() =>
			Temporal.Instant.from(instant)
				.toZonedDateTimeISO(zone)
				.toPlainDate()
				.toString(),
		)(),
		() => date,
	);
};

/** The form's view of an RRULE: FREQ, COUNT and UNTIL as a date */
export const parseRecurrence = (
	rule: IrProperty | undefined,
	anchor: IrProperty | undefined,
): RecurrenceFields => {
	const value =
		rule === undefined
			? ""
			: rule.value.type === "RECUR"
				? rule.value.value
				: textOf(rule);
	const parts = new Map(ruleParts(value));
	const freq = (parts.get("FREQ") ?? "").toUpperCase();
	const until = parts.get("UNTIL");
	return {
		recurrenceFreq: FREQS.has(freq) ? (freq as RecurrenceFreq) : "",
		recurrenceCount: parts.get("COUNT") ?? "",
		recurrenceUntil: until === undefined ? "" : untilToFormDate(until, anchor),
	};
};

const basicDate = (d: Temporal.PlainDate | Temporal.PlainDateTime): string =>
	`${pad(d.year, 4)}${pad(d.month)}${pad(d.day)}`;

const basicTime = (t: Temporal.PlainTime | Temporal.PlainDateTime): string =>
	`${pad(t.hour)}${pad(t.minute)}${pad(t.second)}`;

// The last instant the series may start at: an explicit date-time, or the anchor's time of day on a bare date so that day's occurrence is included
const untilWallTime = (
	raw: string,
	anchorTime: Temporal.PlainTime,
): Option.Option<Temporal.PlainDateTime> =>
	raw.includes("T")
		? plainDateTimeFrom(raw)
		: Option.map(plainDateFrom(raw), (d) => d.toPlainDateTime(anchorTime));

/**
 * Formats a form "until" value as an RRULE UNTIL matching the anchor's form (RFC 5545 section 3.3.10).
 *
 * A zoned anchor needs a UTC UNTIL, a floating anchor a floating one, and a DATE anchor a DATE.
 */
export const formatUntil = (
	raw: string,
	anchor: IrProperty | undefined,
): Option.Option<string> => {
	const value = anchor?.value;
	if (value?.type === "PLAIN_DATE_TIME") {
		return Option.map(
			untilWallTime(raw, value.value.toPlainTime()),
			(wall) => `${basicDate(wall)}T${basicTime(wall)}`,
		);
	}
	if (value?.type === "DATE_TIME") {
		const zoned = value.value;
		return Option.map(untilWallTime(raw, zoned.toPlainTime()), (wall) => {
			const utc = wall
				.toZonedDateTime(zoned.timeZoneId)
				.withTimeZone("UTC")
				.toPlainDateTime();
			return `${basicDate(utc)}T${basicTime(utc)}Z`;
		});
	}
	return Option.map(plainDateFrom(raw), basicDate);
};

/**
 * The RRULE value for the form's recurrence, or none when it does not repeat.
 *
 * With `base` (the stored rule, when FREQ is unchanged) every other part such as INTERVAL or BYDAY is kept and only the bound is replaced.
 */
export const buildRuleValue = (
	fields: RecurrenceFields,
	anchor: IrProperty | undefined,
	base: Option.Option<string>,
): Option.Option<string> => {
	if (fields.recurrenceFreq === "") {
		return Option.none();
	}
	const kept = Option.match(base, {
		onNone: () => [`FREQ=${fields.recurrenceFreq}`],
		onSome: (rule) =>
			ruleParts(rule)
				.filter(([k]) => k !== "COUNT" && k !== "UNTIL")
				.map(([k, v]) => `${k}=${v}`),
	});
	const count = Number.parseInt(fields.recurrenceCount, 10);
	const bound =
		Number.isFinite(count) && count > 0
			? [`COUNT=${count}`]
			: Option.toArray(
					Option.map(
						formatUntil(fields.recurrenceUntil, anchor),
						(u) => `UNTIL=${u}`,
					),
				);
	return Option.some([...kept, ...bound].join(";"));
};

export const ruleProp = (value: string): IrProperty => ({
	name: "RRULE",
	parameters: [],
	value: { type: "RECUR", value },
	isKnown: true,
});

/** The component's RRULE value, if it has one */
export const ruleValueOf = (c: IrComponent): Option.Option<string> => {
	const rule = c.properties.find((p) => p.name === "RRULE")?.value;
	return rule?.type === "RECUR" ? Option.some(rule.value) : Option.none();
};

// ---------------------------------------------------------------------------
// Edit merging
// ---------------------------------------------------------------------------

/** Properties the form owns together, and whether the submitted form changed them */
export interface FieldGroup {
	readonly props: ReadonlyArray<string>;
	readonly changed: boolean;
}

/**
 * Applies an edit to a stored component without disturbing what the user did not change.
 *
 * Properties of changed groups come from `rebuilt`; everything else, including sub-components such as VALARM and properties no group owns, is kept from `original` verbatim.
 */
export const mergeEdit = (
	original: IrComponent,
	rebuilt: IrComponent,
	groups: ReadonlyArray<FieldGroup>,
): IrComponent => {
	const replaced = new Set(
		groups.filter((g) => g.changed).flatMap((g) => g.props),
	);
	return {
		...original,
		properties: [
			...original.properties.filter((p) => !replaced.has(p.name)),
			...rebuilt.properties.filter((p) => replaced.has(p.name)),
		],
	};
};

/** An edited component, plus whether the series' overrides no longer apply */
export interface AppliedEdit {
	readonly component: IrComponent;
	/** The repeat pattern was removed or its frequency changed, so stored exceptions describe slots that no longer exist */
	readonly dropOverrides: boolean;
}

/** How an edit treats a stored repeat pattern */
export interface RecurrenceEdit {
	readonly groups: ReadonlyArray<FieldGroup>;
	/** The stored rule to keep INTERVAL, BYDAY and other parts from, when FREQ is unchanged */
	readonly baseRule: Option.Option<string>;
	/** FREQ changed or repeating was turned off, so stored exceptions describe slots that no longer exist */
	readonly dropExceptions: boolean;
}

/** Decides which recurrence properties an edit rewrites */
export const recurrenceEdit = (
	original: IrComponent,
	before: RecurrenceFields,
	after: RecurrenceFields,
	whenChanged: boolean,
): RecurrenceEdit => {
	const freqChanged = before.recurrenceFreq !== after.recurrenceFreq;
	const boundChanged =
		before.recurrenceCount !== after.recurrenceCount ||
		before.recurrenceUntil !== after.recurrenceUntil;
	const storedRule = ruleValueOf(original);
	// A moved start re-anchors UNTIL, which must match DTSTART's form
	const untilMoves =
		whenChanged && Option.exists(storedRule, (r) => r.includes("UNTIL="));
	return {
		groups: [
			{ props: ["RRULE"], changed: freqChanged || boundChanged || untilMoves },
			{ props: ["EXDATE", "RDATE"], changed: freqChanged },
		],
		baseRule: freqChanged ? Option.none() : storedRule,
		dropExceptions: freqChanged,
	};
};

/** Compares two text fields the way a browser round trip leaves them */
export const sameText = (a: string, b: string): boolean =>
	a.replaceAll("\r\n", "\n").trim() === b.replaceAll("\r\n", "\n").trim();

const csvList = (csv: string): string =>
	csv
		.split(",")
		.map((c) => c.trim())
		.filter((c) => c !== "")
		.join(",");

export const sameCsv = (a: string, b: string): boolean =>
	csvList(a) === csvList(b);
