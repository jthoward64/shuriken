// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Deterministic iCalendar/vCard fixtures: object i is the same on every server

const pad = (n, w = 2) => String(n).padStart(w, "0");
const stamp = (d) =>
	`${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T` +
	`${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;

const YEAR_START = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;

/** One in five events recurs, cycling weekly-unbounded / daily-count / monthly-until */
export function isRecurring(i) {
	return i % 5 === 0;
}

const isMonthly = (i) => isRecurring(i) && (i / 5) % 3 === 2;

// A monthly BYDAY=2TU series starts on its month's 2nd Tuesday; RFC 5545 leaves an
// unsynchronized DTSTART's recurrence set undefined
export function eventStart(i) {
	const d = new Date(
		YEAR_START + ((i * 7919) % 365) * DAY + (8 + (i % 10)) * 3_600_000,
	);
	if (!isMonthly(i)) return d;
	const first = new Date(
		Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, d.getUTCHours()),
	);
	const firstTuesday = 1 + ((2 - first.getUTCDay() + 7) % 7);
	return new Date(first.getTime() + (firstTuesday + 7 - 1) * DAY);
}

function vevent(uid, start, summary, extra) {
	const end = new Date(start.getTime() + 3_600_000);
	return [
		"BEGIN:VEVENT",
		`UID:${uid}`,
		"DTSTAMP:20260101T000000Z",
		`DTSTART:${stamp(start)}`,
		`DTEND:${stamp(end)}`,
		`SUMMARY:${summary}`,
		"DESCRIPTION:Benchmark fixture with a body long enough to resemble a real invite.",
		"LOCATION:Room 4",
		...extra,
		"END:VEVENT",
	];
}

const wrap = (lines) =>
	[
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//dav-bench//EN",
		...lines,
		"END:VCALENDAR",
		"",
	].join("\r\n");

export function event(i, uid, rev = 0) {
	const start = eventStart(i);
	const summary = `Event ${i}${rev ? ` rev ${rev}` : ""}`;
	if (!isRecurring(i))
		return wrap(vevent(uid, start, summary, rev ? [`SEQUENCE:${rev}`] : []));
	switch ((i / 5) % 3) {
		case 0: {
			// unbounded weekly, third instance cancelled, fifth moved an hour later
			const exdate = new Date(start.getTime() + 14 * DAY);
			const moved = new Date(start.getTime() + 28 * DAY);
			return wrap([
				...vevent(uid, start, summary, [
					"RRULE:FREQ=WEEKLY",
					`EXDATE:${stamp(exdate)}`,
				]),
				...vevent(
					uid,
					new Date(moved.getTime() + 3_600_000),
					`${summary} (moved)`,
					[`RECURRENCE-ID:${stamp(moved)}`],
				),
			]);
		}
		case 1:
			return wrap(vevent(uid, start, summary, ["RRULE:FREQ=DAILY;COUNT=30"]));
		default:
			return wrap(
				vevent(uid, start, summary, [
					"RRULE:FREQ=MONTHLY;BYDAY=2TU;UNTIL=20271231T000000Z",
				]),
			);
	}
}

/**
 * How many of seed objects 0..size-1 a calendar-query time-range [startMs, endMs)
 * must match (RFC 4791 9.9 overlap). Windows are at least four weeks long, so a
 * weekly or monthly series starting before the window's end always has an instance in it.
 */
export function windowCount(size, startMs, endMs) {
	let n = 0;
	for (let i = 0; i < size; i++) {
		const s = eventStart(i).getTime();
		if (s >= endMs) continue;
		if (!isRecurring(i)) {
			if (s + 3_600_000 > startMs) n++;
		} else if ((i / 5) % 3 === 1) {
			if (s + 29 * DAY + 3_600_000 > startMs) n++;
		} else {
			n++;
		}
	}
	return n;
}

/** How many seed cards' FN ("Contact <i>") contain "Contact <needle>" */
export function cardMatchCount(size, needle) {
	const prefix = String(needle);
	let n = 0;
	for (let i = 0; i < size; i++) if (String(i).startsWith(prefix)) n++;
	return n;
}

/** A weekly series plus one overridden instance `n` weeks in */
export function recurringWithOverride(i, uid, n) {
	const start = eventStart(i);
	const instance = new Date(start.getTime() + n * 7 * DAY);
	return wrap([
		...vevent(uid, start, `Series ${i}`, ["RRULE:FREQ=WEEKLY"]),
		...vevent(
			uid,
			new Date(instance.getTime() + 1_800_000),
			`Series ${i} (override ${n})`,
			[`RECURRENCE-ID:${stamp(instance)}`],
		),
	]);
}

export function vcard(i, uid, rev = 0) {
	return [
		"BEGIN:VCARD",
		"VERSION:3.0",
		`UID:${uid}`,
		`FN:Contact ${i}${rev ? ` rev ${rev}` : ""}`,
		`N:Contact;${i};;;`,
		`EMAIL;TYPE=INTERNET:contact${i}@example.com`,
		`TEL;TYPE=CELL:+1555${pad(i % 10_000_000, 7)}`,
		"ORG:Bench Corp",
		"END:VCARD",
		"",
	].join("\r\n");
}

export { stamp };
