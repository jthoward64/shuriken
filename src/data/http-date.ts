// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// IMF-fixdate, the HTTP date format (RFC 9110 section 5.6.7).
//
// `Sun, 06 Nov 1994 08:49:37 GMT` - fixed width, always GMT, always English
// day and month abbreviations. Used by `Last-Modified`, `Expires`, and the
// WebDAV-Push `expires` element.
//
// Hand-rolled on Temporal rather than `Date`, which this codebase does not
// use: the format is fixed, so parsing it is a regex and a construction.
// ---------------------------------------------------------------------------

import { Option } from "effect";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const MONTHS = [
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

const DAYS_IN_WEEK = 7;
const MS_PER_DAY = 86_400_000;
const EPOCH_DAY_OF_WEEK = 4; // 1970-01-01 was a Thursday

const ISO_SECONDS = /^([+-]?\d+)-(\d{2})-(\d{2})T(\d{2}:\d{2}:\d{2})Z$/u;

const IMF_FIXDATE =
	/^[A-Za-z]{3}, (\d{2}) ([A-Za-z]{3}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/u;

/** Formats an instant as IMF-fixdate */
export const toHttpDate = (instant: Temporal.Instant): string => {
	// Instant#toString avoids resolving a UTC ZonedDateTime, several times the cost
	const [, year, month, day, time] =
		ISO_SECONDS.exec(instant.toString({ smallestUnit: "second" })) ?? [];
	const epochDay = Math.floor(instant.epochMilliseconds / MS_PER_DAY);
	const weekday =
		(((epochDay + EPOCH_DAY_OF_WEEK) % DAYS_IN_WEEK) + DAYS_IN_WEEK) %
		DAYS_IN_WEEK;
	return `${DAYS[weekday]}, ${day} ${MONTHS[Number(month) - 1]} ${year} ${time} GMT`;
};

/**
 * Parses IMF-fixdate. `None` for anything else, including the two obsolete
 * formats RFC 9110 lists: they appear only in pre-1995 servers' output, never
 * in a request a client generates, which is the only place this parses.
 *
 * The day-of-week in the input is ignored rather than cross-checked, per RFC
 * 9110's advice to accept a date whose weekday disagrees with its date.
 */
export const parseHttpDate = (
	value: string,
): Option.Option<Temporal.Instant> => {
	const match = IMF_FIXDATE.exec(value.trim());
	if (match === null) {
		return Option.none();
	}
	const monthIndex = MONTHS.indexOf(match[2] as (typeof MONTHS)[number]);
	if (monthIndex < 0) {
		return Option.none();
	}
	const parsed = Temporal.ZonedDateTime.from({
		timeZone: "UTC",
		year: Number(match[3]),
		month: monthIndex + 1,
		day: Number(match[1]),
		hour: Number(match[4]),
		minute: Number(match[5]),
		second: Number(match[6]),
	});
	return Option.some(parsed.toInstant());
};
