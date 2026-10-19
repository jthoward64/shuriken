// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Match, Option } from "effect";
import type { Temporal } from "temporal-polyfill";
import type { EventTime } from "#src/data/icalendar/occurrences.ts";

const MONTH_NAMES = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
] as const;

// Indexed by Temporal `dayOfWeek` - 1 (ISO: Monday = 1)
const WEEKDAY_NAMES = [
	"Mon",
	"Tue",
	"Wed",
	"Thu",
	"Fri",
	"Sat",
	"Sun",
] as const;

const HALF_DAY = 12;

type DateLike =
	| Temporal.PlainDate
	| Temporal.PlainDateTime
	| Temporal.ZonedDateTime;

type TimeLike = Temporal.PlainDateTime | Temporal.ZonedDateTime;

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** "9:05 AM" */
export const clockLabel = (t: TimeLike): string => {
	const period = t.hour < HALF_DAY ? "AM" : "PM";
	const h12 = t.hour % HALF_DAY === 0 ? HALF_DAY : t.hour % HALF_DAY;
	return `${h12}:${pad2(t.minute)} ${period}`;
};

/** "Mon, Jun 1" */
export const dayLabel = (d: DateLike): string =>
	`${WEEKDAY_NAMES[d.dayOfWeek - 1]}, ${MONTH_NAMES[d.month - 1]} ${d.day}`;

/** "Mon, Jun 1, 2026" */
export const fullDayLabel = (d: DateLike): string =>
	`${dayLabel(d)}, ${d.year}`;

/** "Jun 2026" */
export const monthLabel = (ym: Temporal.PlainYearMonth): string =>
	`${MONTH_NAMES[ym.month - 1]} ${ym.year}`;

/** "Jun 1, 2026" */
export const shortDateLabel = (d: DateLike): string =>
	`${MONTH_NAMES[d.month - 1]} ${d.day}, ${d.year}`;

// A wall-clock point with no zone suffix
const pointLabel = (t: TimeLike, day: (d: DateLike) => string): string =>
	`${day(t)} · ${clockLabel(t)}`;

/** Label for one point in time; a zoned time shows its own wall time and zone, since the server cannot know the viewer's */
export const formatWhen = (t: EventTime, day = dayLabel): string =>
	Match.value(t).pipe(
		Match.discriminatorsExhaustive("kind")({
			date: (d) => day(d.value),
			floating: (f) => pointLabel(f.value, day),
			zoned: (z) => `${pointLabel(z.value, day)} (${z.value.timeZoneId})`,
		}),
	);

const sameDay = (a: DateLike, b: DateLike): boolean =>
	a.year === b.year && a.month === b.month && a.day === b.day;

// A timed range: the end shows only its clock when it falls on the start's day
const timedRange = (start: TimeLike, end: Option.Option<EventTime>): string => {
	const from = pointLabel(start, fullDayLabel);
	return Option.match(end, {
		onNone: () => from,
		onSome: (e) =>
			Match.value(e).pipe(
				Match.discriminatorsExhaustive("kind")({
					date: (d) => `${from} – ${fullDayLabel(d.value)}`,
					floating: (f) =>
						`${from} – ${sameDay(start, f.value) ? clockLabel(f.value) : pointLabel(f.value, fullDayLabel)}`,
					zoned: (z) =>
						`${from} – ${sameDay(start, z.value) ? clockLabel(z.value) : pointLabel(z.value, fullDayLabel)}`,
				}),
			),
	});
};

// The last day an all-day range covers, when it covers more than one (DTEND is exclusive)
const lastDay = (
	start: Temporal.PlainDate,
	end: Option.Option<EventTime>,
): Option.Option<Temporal.PlainDate> =>
	Option.flatMap(end, (e) => {
		if (e.kind !== "date") {
			return Option.none();
		}
		const last = e.value.subtract({ days: 1 });
		return last.since(start).sign > 0 ? Option.some(last) : Option.none();
	});

/** Label for a start/end range; a one-day all-day event shows one date */
export const formatRange = (
	start: EventTime,
	end: Option.Option<EventTime>,
): string =>
	Match.value(start).pipe(
		Match.discriminatorsExhaustive("kind")({
			date: (d) =>
				Option.match(lastDay(d.value, end), {
					onNone: () => fullDayLabel(d.value),
					onSome: (last) => `${fullDayLabel(d.value)} – ${fullDayLabel(last)}`,
				}),
			floating: (f) => timedRange(f.value, end),
			zoned: (z) => `${timedRange(z.value, end)} (${z.value.timeZoneId})`,
		}),
	);

const FREQ_WORDS: Readonly<Record<string, { unit: string; adverb: string }>> = {
	DAILY: { unit: "day", adverb: "daily" },
	WEEKLY: { unit: "week", adverb: "weekly" },
	MONTHLY: { unit: "month", adverb: "monthly" },
	YEARLY: { unit: "year", adverb: "yearly" },
};

const BYDAY_NAMES: Readonly<Record<string, string>> = {
	MO: "Mon",
	TU: "Tue",
	WE: "Wed",
	TH: "Thu",
	FR: "Fri",
	SA: "Sat",
	SU: "Sun",
};

const ruleParts = (rule: string): ReadonlyMap<string, string> =>
	new Map(
		rule.split(";").flatMap((part) => {
			const [k, v] = part.split("=", 2);
			return k === undefined || v === undefined
				? []
				: [[k.toUpperCase(), v] as const];
		}),
	);

// "on Mon, Wed" for plain weekday lists; ordinal forms like 1MO are left to the cadence alone
const weekdaysPhrase = (byday: string | undefined): string => {
	const names = (byday ?? "")
		.split(",")
		.map((d) => BYDAY_NAMES[d.toUpperCase()]);
	return byday === undefined || names.some((n) => n === undefined)
		? ""
		: ` on ${names.join(", ")}`;
};

// ", 10 times" or ", until Jun 30, 2026"
const endPhrase = (
	count: string | undefined,
	until: string | undefined,
): string => {
	if (count !== undefined) {
		return `, ${count} times`;
	}
	const m = until === undefined ? null : UNTIL_DATE.exec(until);
	return m === null
		? ""
		: `, until ${MONTH_NAMES[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
};

const UNTIL_DATE = /^(\d{4})(\d{2})(\d{2})/u;

/** Human summary of an RRULE value, e.g. "Repeats weekly on Mon, Wed, 10 times" */
export const recurrenceLabel = (rule: string): string => {
	const parts = ruleParts(rule);
	const words = FREQ_WORDS[(parts.get("FREQ") ?? "").toUpperCase()];
	if (words === undefined) {
		return "Repeats";
	}
	const interval = Number.parseInt(parts.get("INTERVAL") ?? "1", 10);
	const cadence =
		Number.isFinite(interval) && interval > 1
			? `Every ${interval} ${words.unit}s`
			: `Repeats ${words.adverb}`;
	return `${cadence}${weekdaysPhrase(parts.get("BYDAY"))}${endPhrase(parts.get("COUNT"), parts.get("UNTIL"))}`;
};

const FORM_RULE_PARTS: ReadonlySet<string> = new Set([
	"FREQ",
	"COUNT",
	"UNTIL",
]);

/** A summary of a stored rule whose parts go beyond what the edit form shows, absent when the form shows all of it */
export const uneditableRuleNote = (rule: string): Option.Option<string> =>
	[...ruleParts(rule).keys()].some((k) => !FORM_RULE_PARTS.has(k))
		? Option.some(recurrenceLabel(rule))
		: Option.none();
