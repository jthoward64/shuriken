// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// hasOccurrenceInRange — RFC 5545 RRULE expansion for CalDAV time-range filters
//
// Uses rrule-temporal to expand a master VEVENT's RRULE and check whether any
// occurrence falls within the requested time range.
//
// RECURRENCE-ID overrides: the override VEVENT's RECURRENCE-ID is added to
// exDate so the master rule skips that slot. The override itself is evaluated
// by the existing non-RRULE path in evalComponentTimeRange.
// ---------------------------------------------------------------------------

import { RRuleTemporal } from "rrule-temporal";
import type { IrComponent, IrValue } from "#src/data/ir.ts";
import type { ResolutionZone } from "../resolve-floating.ts";

const BOUNDED_RRULE = /(?:^|;)(?:COUNT|UNTIL)=/u;
const COUNTED_RRULE = /(?:^|;)COUNT=/u;
const RRULE_FREQ = /(?:^|;)FREQ=([A-Z]+)/u;

// An all-day occurrence starts when the day starts in the resolution zone
const dateToZdt = (
	date: Temporal.PlainDate,
	zone: ResolutionZone,
): Temporal.ZonedDateTime => date.toPlainDateTime().toZonedDateTime(zone);

/** Single date/time IrValue → ZonedDateTime, or undefined. */
const irSingleValueToZdt = (
	v: IrValue,
	zone: ResolutionZone,
): Temporal.ZonedDateTime | undefined => {
	if (v.type === "DATE_TIME") {
		return v.value;
	}
	if (v.type === "DATE") {
		return dateToZdt(v.value, zone);
	}
	if (v.type === "PLAIN_DATE_TIME") {
		// Floating — the wall time is read in the resolution zone (RFC 4791 7.3)
		return v.value.toZonedDateTime(zone);
	}
	return undefined;
};

/** Any EXDATE/RDATE IrValue variant → list of ZonedDateTimes. */
const irDateListToZdts = (
	v: IrValue,
	zone: ResolutionZone,
): Array<Temporal.ZonedDateTime> => {
	if (v.type === "DATE_TIME_LIST") {
		return v.value.map((dt) =>
			// Floating items (PlainDateTime) carry no zone — read in the resolution
			// zone, matching the single-value rule above
			"timeZoneId" in dt ? dt : dt.toZonedDateTime(zone),
		);
	}
	if (v.type === "DATE_LIST") {
		return v.value.map((pd) => dateToZdt(pd, zone));
	}
	// Single-value fallback (some clients emit EXDATE with a single DATE_TIME)
	const single = irSingleValueToZdt(v, zone);
	return single ? [single] : [];
};

const TWO_DIGITS = 2;
const YEAR_DIGITS = 4;
const pad = (n: number, width = TWO_DIGITS): string =>
	String(n).padStart(width, "0");

/**
 * rrule-temporal requires an RRULE `UNTIL` to be a UTC datetime (trailing `Z`)
 * or a DATE, and THROWS otherwise. Real-world clients (Google, Apple, older
 * Exchange) routinely emit a naive local datetime `UNTIL=YYYYMMDDTHHMMSS` with
 * no `Z`; left unhandled, one such event crashes the entire calendar-query
 * REPORT (HTTP 500), which stops a client like iOS from syncing the collection
 * at all.
 *
 * Rewrite a naive datetime UNTIL to its UTC equivalent. RFC 5545 §3.3.10 says a
 * datetime UNTIL shares DTSTART's time reference, so the naive value is
 * interpreted in DTSTART's timezone (e.g. `UNTIL=20260502T010000` with
 * `DTSTART;TZID=America/New_York` is 01:00 New York → 05:00 UTC), not blindly as
 * UTC — otherwise the series-end bound is off by the zone offset and can drop the
 * final occurrence. When DTSTART is floating or absent the value is read in
 * `zone`, matching how floating DTSTARTs are resolved elsewhere in this module.
 * Already-UTC (`…Z`) and DATE-only UNTILs are left untouched (rrule-temporal
 * accepts both).
 */
export const normalizeRruleUntil = (
	rruleString: string,
	zone: ResolutionZone,
	dtstart?: Temporal.ZonedDateTime,
): string => {
	const timeZone = dtstart?.timeZoneId ?? zone;
	return rruleString.replace(
		/UNTIL=(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?![\dZ])/gu,
		// biome-ignore lint/complexity/useMaxParams: String.prototype.replace hands the callback one argument per capture group
		(_match, y, mo, d, h, mi, s) => {
			const utc = Temporal.PlainDateTime.from({
				year: Number(y),
				month: Number(mo),
				day: Number(d),
				hour: Number(h),
				minute: Number(mi),
				second: Number(s),
			})
				.toZonedDateTime(timeZone)
				.toInstant()
				.toZonedDateTimeISO("UTC");
			return `UNTIL=${pad(utc.year, YEAR_DIGITS)}${pad(utc.month)}${pad(utc.day)}T${pad(utc.hour)}${pad(utc.minute)}${pad(utc.second)}Z`;
		},
	);
};

// ---------------------------------------------------------------------------
// Bounded expansion — RRULE occurrence generation is otherwise unbounded: a
// rule like `FREQ=SECONDLY` with no COUNT/UNTIL, queried over a wide/open
// time-range, would enumerate tens of millions of occurrences synchronously.
// Stepping with `rule.next()` (or `rule.all(iterator)`) allows an early exit
// that `.between()`, which builds its whole array, does not, so occurrence
// generation is capped here by both a hard iteration count and
// a wall-clock budget, independent of how wide the caller's range is. Either
// cap tripping just truncates the occurrence list rather than failing the
// request — callers see "no more occurrences found," not an error.
// ---------------------------------------------------------------------------

/**
 * True for RRULEs dense enough to be pathological even under the expansion
 * caps above — `FREQ=SECONDLY`/`MINUTELY` with no `COUNT`/`UNTIL` bound
 * generates an occurrence for every second/minute from DTSTART onward.
 * Used at PUT time (`http/dav/methods/put.ts`) to reject such rules
 * up front rather than silently truncating query results against them later.
 */
export const isUnboundedHighFrequencyRrule = (rruleValue: string): boolean => {
	const freqMatch = RRULE_FREQ.exec(rruleValue);
	const freq = freqMatch?.[1];
	if (freq !== "SECONDLY" && freq !== "MINUTELY") {
		return false;
	}
	return !BOUNDED_RRULE.test(rruleValue);
};

export interface RruleExpansionLimits {
	readonly maxOccurrencesChecked: number;
	readonly timeBudgetMs: number;
}

const DEFAULT_RRULE_MAX_OCCURRENCES_CHECKED = 200_000;
const DEFAULT_RRULE_TIME_BUDGET_MS = 250;

export const DEFAULT_RRULE_LIMITS: RruleExpansionLimits = {
	maxOccurrencesChecked: DEFAULT_RRULE_MAX_OCCURRENCES_CHECKED,
	timeBudgetMs: DEFAULT_RRULE_TIME_BUDGET_MS,
};

const TIME_CHECK_EVERY = 500;

/** The window an expansion is bounded by, plus how the component's times are read. */
export interface OccurrenceQuery {
	/** Inclusive start of the query time range. */
	readonly queryStart: Temporal.Instant;
	/** Exclusive end of the query time range. */
	readonly queryEnd: Temporal.Instant;
	/** Zone that floating and DATE values are read in. */
	readonly zone: ResolutionZone;
	readonly limits?: RruleExpansionLimits;
	/** Stop as soon as one occurrence lands in range. */
	readonly stopAtFirst?: boolean;
}

/**
 * Visits occurrences in order until `visit` returns false, starting at the
 * window for an uncounted rule. A COUNT rule's set is numbered from DTSTART, so
 * `next` would rescan from there on every step; it is walked once instead.
 */
const visitOccurrences = (
	rule: RRuleTemporal,
	counted: boolean,
	queryStart: Temporal.Instant,
	visit: (occ: Temporal.ZonedDateTime) => boolean,
): void => {
	if (counted) {
		rule.all(visit);
		return;
	}
	let occ = rule.next(queryStart.toZonedDateTimeISO("UTC"), true);
	while (occ !== null && visit(occ)) {
		occ = rule.next(occ, false);
	}
};

const boundedOccurrencesInRange = (
	rule: RRuleTemporal,
	queryStart: Temporal.Instant,
	queryEnd: Temporal.Instant,
	bounds: {
		readonly counted: boolean;
		readonly limits: RruleExpansionLimits;
		readonly stopAtFirst: boolean;
		/** Epoch milliseconds of EXDATE and overridden slots */
		readonly excluded: ReadonlySet<number>;
	},
): ReadonlyArray<Temporal.Instant> => {
	const { limits, stopAtFirst, excluded } = bounds;
	// Collected in the callback, whose early exits are what bound unbounded rules
	const results: Array<Temporal.Instant> = [];
	const startedAt = Temporal.Now.instant();
	let checked = 0;
	visitOccurrences(rule, bounds.counted, queryStart, (occZdt) => {
		checked += 1;
		const epochMs = occZdt.epochMilliseconds;
		const inst = Temporal.Instant.fromEpochMilliseconds(epochMs);
		// Occurrences come out in chronological order — once we're at/past the
		// end of the range nothing further can match, so stop entirely.
		if (Temporal.Instant.compare(inst, queryEnd) >= 0) {
			return false;
		}
		if (
			Temporal.Instant.compare(inst, queryStart) >= 0 &&
			!excluded.has(epochMs)
		) {
			results.push(inst);
			// An existence check needs only the first hit; expanding an
			// open-ended range further would blow rrule-temporal's iteration cap.
			if (stopAtFirst) {
				return false;
			}
		}
		if (checked >= limits.maxOccurrencesChecked) {
			return false;
		}
		if (checked % TIME_CHECK_EVERY === 0) {
			const elapsedMs = startedAt.until(Temporal.Now.instant(), {
				largestUnit: "milliseconds",
			}).milliseconds;
			if (elapsedMs >= limits.timeBudgetMs) {
				return false;
			}
		}
		return true;
	});
	return results;
};

// ---------------------------------------------------------------------------
// hasOccurrenceInRange
// ---------------------------------------------------------------------------

// Every value of a repeated date-list property (EXDATE / RDATE) as ZonedDateTimes
const dateListValues = (
	vevent: IrComponent,
	name: string,
	zone: ResolutionZone,
): Array<Temporal.ZonedDateTime> => {
	const out: Array<Temporal.ZonedDateTime> = [];
	for (const prop of vevent.properties) {
		if (prop.name === name) {
			out.push(...irDateListToZdts(prop.value, zone));
		}
	}
	return out;
};

// RECURRENCE-ID slots taken over by a sibling override of the same UID. They
// join exDate so the master rule stops emitting them.
const overriddenInstants = (
	vcalRoot: IrComponent,
	vevent: IrComponent,
	zone: ResolutionZone,
): Array<Temporal.ZonedDateTime> => {
	const uidValue = vevent.properties.find((p) => p.name === "UID")?.value;
	if (uidValue?.type !== "TEXT") {
		return [];
	}
	const out: Array<Temporal.ZonedDateTime> = [];
	for (const sibling of vcalRoot.components) {
		if (sibling === vevent || sibling.name !== vevent.name) {
			continue;
		}
		const sibUid = sibling.properties.find((p) => p.name === "UID")?.value;
		if (sibUid?.type !== "TEXT" || sibUid.value !== uidValue.value) {
			continue;
		}
		const recIdProp = sibling.properties.find(
			(p) => p.name === "RECURRENCE-ID",
		);
		if (!recIdProp) {
			continue;
		}
		const zdt = irSingleValueToZdt(recIdProp.value, zone);
		if (zdt) {
			out.push(zdt);
		}
	}
	return out;
};

/**
 * Returns the DTSTART instants of all master RRULE occurrences in
 * [queryStart, queryEnd).
 *
 * @param vcalRoot   The VCALENDAR root component — used to find RECURRENCE-ID
 *                   sibling overrides that should be excluded from the master.
 * @param vevent     The master recurring component (VEVENT / VTODO etc.).
 * @param queryStart Inclusive start of the query time range.
 * @param queryEnd   Exclusive end of the query time range.
 * @param zone       Zone that floating and DATE values are read in.
 */
export const getOccurrenceInstantsInRange = (
	vcalRoot: IrComponent,
	vevent: IrComponent,
	query: OccurrenceQuery,
): ReadonlyArray<Temporal.Instant> => {
	const {
		queryStart,
		queryEnd,
		zone,
		limits = DEFAULT_RRULE_LIMITS,
		stopAtFirst = false,
	} = query;
	const rruleProp = vevent.properties.find((p) => p.name === "RRULE");
	if (rruleProp?.value.type !== "RECUR") {
		return [];
	}

	const dtstartProp = vevent.properties.find((p) => p.name === "DTSTART");
	const dtstart = dtstartProp
		? irSingleValueToZdt(dtstartProp.value, zone)
		: undefined;

	const rruleString = normalizeRruleUntil(rruleProp.value.value, zone, dtstart);

	const exDate = dateListValues(vevent, "EXDATE", zone).concat(
		overriddenInstants(vcalRoot, vevent, zone),
	);
	const rDate = dateListValues(vevent, "RDATE", zone);

	const baseRule = new RRuleTemporal({
		rruleString,
		...(dtstart !== undefined ? { dtstart } : {}),
	});
	const rule = rDate.length > 0 ? baseRule.with({ rDate }) : baseRule;

	// Excluded after generation rather than handed to rrule-temporal, which would let COUNT skip past them (RFC 5545 section 3.8.5.1 counts the rule's own instances)
	return boundedOccurrencesInRange(rule, queryStart, queryEnd, {
		counted: COUNTED_RRULE.test(rruleString),
		limits,
		stopAtFirst,
		excluded: new Set(exDate.map((z) => z.epochMilliseconds)),
	});
};

/**
 * Returns true if the master RRULE event has at least one occurrence in
 * [queryStart, queryEnd).
 *
 * @param vcalRoot   The VCALENDAR root component — used to find RECURRENCE-ID
 *                   sibling overrides that should be excluded from the master.
 * @param vevent     The master recurring component (VEVENT / VTODO etc.).
 * @param queryStart Inclusive start of the query time range.
 * @param queryEnd   Exclusive end of the query time range.
 * @param zone       Zone that floating and DATE values are read in.
 */
export const hasOccurrenceInRange = (
	vcalRoot: IrComponent,
	vevent: IrComponent,
	query: OccurrenceQuery,
): boolean =>
	getOccurrenceInstantsInRange(vcalRoot, vevent, {
		...query,
		stopAtFirst: true,
	}).length > 0;
