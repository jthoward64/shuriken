// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Option } from "effect";
import { Temporal } from "temporal-polyfill";
import type { IrComponent } from "#src/data/ir.ts";
import { decodeICalendar } from "./codec.ts";
import {
	type EventTime,
	expandSeries,
	type Occurrence,
	occurrenceAt,
	type RecurrenceKey,
	recurrenceKeyFrom,
	recurrenceKeyOf,
} from "./occurrences.ts";
import { resolutionZone, UTC } from "./resolve-floating.ts";

const decode = (lines: ReadonlyArray<string>): IrComponent =>
	Effect.runSync(
		decodeICalendar(
			[
				"BEGIN:VCALENDAR",
				"VERSION:2.0",
				"PRODID:test",
				...lines,
				"END:VCALENDAR",
				"",
			].join("\r\n"),
		),
	).root;

const window = (start: string, end: string, zone = UTC) => ({
	start: Temporal.Instant.from(start),
	end: Temporal.Instant.from(end),
	zone,
});

const show = (t: EventTime): string => t.value.toString();

const summarize = (occ: Occurrence) => ({
	kind: occ.kind,
	start: show(occ.start),
	end: Option.getOrNull(Option.map(occ.end, show)),
	key: Option.getOrNull(occ.recurrenceId),
});

describe("expandSeries", () => {
	it("skips EXDATEs and replaces overridden slots with the override", () => {
		const root = decode([
			"BEGIN:VEVENT",
			"UID:a",
			"DTSTART:20260601T090000",
			"DTEND:20260601T093000",
			"RRULE:FREQ=WEEKLY;COUNT=4",
			"EXDATE:20260608T090000",
			"SUMMARY:standup",
			"END:VEVENT",
			"BEGIN:VEVENT",
			"UID:a",
			"RECURRENCE-ID:20260615T090000",
			"DTSTART:20260616T140000",
			"DTEND:20260616T150000",
			"SUMMARY:moved",
			"END:VEVENT",
		]);
		const out = expandSeries(
			root,
			"VEVENT",
			window("2026-05-01T00:00:00Z", "2026-07-01T00:00:00Z"),
		).map(summarize);
		expect(out).toEqual([
			{
				kind: "occurrence",
				start: "2026-06-01T09:00:00",
				end: "2026-06-01T09:30:00",
				key: "20260601T090000",
			},
			{
				kind: "override",
				start: "2026-06-16T14:00:00",
				end: "2026-06-16T15:00:00",
				key: "20260615T090000",
			},
			{
				kind: "occurrence",
				start: "2026-06-22T09:00:00",
				end: "2026-06-22T09:30:00",
				key: "20260622T090000",
			},
		]);
	});

	it("keeps a zoned series on its wall time across a DST change and keys it in UTC", () => {
		const root = decode([
			"BEGIN:VEVENT",
			"UID:a",
			"DTSTART;TZID=America/New_York:20260301T090000",
			"DTEND;TZID=America/New_York:20260301T100000",
			"RRULE:FREQ=WEEKLY;COUNT=3",
			"END:VEVENT",
		]);
		const out = expandSeries(
			root,
			"VEVENT",
			window("2026-02-01T00:00:00Z", "2026-04-01T00:00:00Z"),
		);
		expect(out.map((o) => show(o.start))).toEqual([
			"2026-03-01T09:00:00-05:00[America/New_York]",
			"2026-03-08T09:00:00-04:00[America/New_York]",
			"2026-03-15T09:00:00-04:00[America/New_York]",
		]);
		expect(out.map((o) => Option.getOrNull(o.recurrenceId))).toEqual([
			"20260301T140000Z",
			"20260308T130000Z",
			"20260315T130000Z",
		]);
	});

	it("keeps a floating wall time that a DST gap would otherwise move", () => {
		const root = decode([
			"BEGIN:VEVENT",
			"UID:a",
			"DTSTART:20260301T023000",
			"RRULE:FREQ=WEEKLY;COUNT=3",
			"END:VEVENT",
		]);
		const out = expandSeries(
			root,
			"VEVENT",
			window(
				"2026-02-01T00:00:00Z",
				"2026-04-01T00:00:00Z",
				resolutionZone("America/New_York"),
			),
		);
		expect(out.map((o) => show(o.start))).toEqual([
			"2026-03-01T02:30:00",
			"2026-03-08T02:30:00",
			"2026-03-15T02:30:00",
		]);
	});

	it("expands all-day series as dates", () => {
		const root = decode([
			"BEGIN:VEVENT",
			"UID:a",
			"DTSTART;VALUE=DATE:20240229",
			"DTEND;VALUE=DATE:20240301",
			"RRULE:FREQ=YEARLY;COUNT=2",
			"END:VEVENT",
		]);
		const out = expandSeries(
			root,
			"VEVENT",
			window("2024-01-01T00:00:00Z", "2030-01-01T00:00:00Z"),
		).map(summarize);
		expect(out[0]).toEqual({
			kind: "occurrence",
			start: "2024-02-29",
			end: "2024-03-01",
			key: "20240229",
		});
	});

	it("includes an occurrence that starts before the window and runs into it", () => {
		const root = decode([
			"BEGIN:VEVENT",
			"UID:a",
			"DTSTART:20260601T200000",
			"DTEND:20260603T080000",
			"RRULE:FREQ=WEEKLY;COUNT=2",
			"END:VEVENT",
		]);
		const out = expandSeries(
			root,
			"VEVENT",
			window("2026-06-02T00:00:00Z", "2026-06-03T00:00:00Z"),
		);
		expect(out.map((o) => show(o.start))).toEqual(["2026-06-01T20:00:00"]);
	});

	it("drops cancelled overrides and their slot", () => {
		const root = decode([
			"BEGIN:VEVENT",
			"UID:a",
			"DTSTART:20260601T090000",
			"RRULE:FREQ=DAILY;COUNT=3",
			"END:VEVENT",
			"BEGIN:VEVENT",
			"UID:a",
			"RECURRENCE-ID:20260602T090000",
			"DTSTART:20260602T090000",
			"STATUS:CANCELLED",
			"END:VEVENT",
		]);
		const out = expandSeries(
			root,
			"VEVENT",
			window("2026-06-01T00:00:00Z", "2026-06-10T00:00:00Z"),
		);
		expect(out.map((o) => show(o.start))).toEqual([
			"2026-06-01T09:00:00",
			"2026-06-03T09:00:00",
		]);
	});

	it("returns a non-recurring event once, only when it overlaps", () => {
		const root = decode([
			"BEGIN:VEVENT",
			"UID:a",
			"DTSTART:20260601T090000Z",
			"DURATION:PT1H",
			"END:VEVENT",
		]);
		const inside = expandSeries(
			root,
			"VEVENT",
			window("2026-06-01T09:30:00Z", "2026-06-02T00:00:00Z"),
		).map(summarize);
		expect(inside).toEqual([
			{
				kind: "single",
				start: "2026-06-01T09:00:00+00:00[UTC]",
				end: "2026-06-01T10:00:00+00:00[UTC]",
				key: null,
			},
		]);
		expect(
			expandSeries(
				root,
				"VEVENT",
				window("2026-06-01T10:00:00Z", "2026-06-02T00:00:00Z"),
			),
		).toEqual([]);
	});
});

describe("recurrenceKeyOf", () => {
	it("formats each value form", () => {
		expect(
			recurrenceKeyOf({
				kind: "date",
				value: Temporal.PlainDate.from("2026-06-01"),
			}),
		).toBe("20260601");
		expect(
			recurrenceKeyOf({
				kind: "floating",
				value: Temporal.PlainDateTime.from("2026-06-01T09:05:07"),
			}),
		).toBe("20260601T090507");
		expect(
			recurrenceKeyOf({
				kind: "zoned",
				value: Temporal.ZonedDateTime.from(
					"2026-06-01T09:00:00+02:00[Europe/Berlin]",
				),
			}),
		).toBe("20260601T070000Z");
	});
});

describe("occurrenceAt", () => {
	const root = decode([
		"BEGIN:VEVENT",
		"UID:a",
		"DTSTART:20260601T090000",
		"DTEND:20260601T093000",
		"RRULE:FREQ=WEEKLY;COUNT=4",
		"EXDATE:20260608T090000",
		"SUMMARY:standup",
		"END:VEVENT",
		"BEGIN:VEVENT",
		"UID:a",
		"RECURRENCE-ID:20260615T090000",
		"DTSTART:20260616T140000",
		"DTEND:20260616T150000",
		"SUMMARY:moved",
		"END:VEVENT",
		"BEGIN:VEVENT",
		"UID:a",
		"RECURRENCE-ID:20260622T090000",
		"DTSTART:20260622T090000",
		"STATUS:CANCELLED",
		"END:VEVENT",
	]);
	const at = (key: string) =>
		Option.map(
			occurrenceAt(root, "VEVENT", key as RecurrenceKey, UTC),
			summarize,
		);

	it("finds a generated slot", () => {
		expect(at("20260601T090000")).toEqual(
			Option.some({
				kind: "occurrence",
				start: "2026-06-01T09:00:00",
				end: "2026-06-01T09:30:00",
				key: "20260601T090000",
			}),
		);
	});

	it("finds an override by its original slot", () => {
		expect(at("20260615T090000")).toEqual(
			Option.some({
				kind: "override",
				start: "2026-06-16T14:00:00",
				end: "2026-06-16T15:00:00",
				key: "20260615T090000",
			}),
		);
	});

	it("finds nothing for an excluded, cancelled or never-generated slot", () => {
		expect(at("20260608T090000")).toEqual(Option.none());
		expect(at("20260622T090000")).toEqual(Option.none());
		expect(at("20260602T090000")).toEqual(Option.none());
	});

	it("finds a slot of a zoned series by its UTC key", () => {
		const zoned = decode([
			"BEGIN:VEVENT",
			"UID:b",
			"DTSTART;TZID=Europe/Berlin:20260601T090000",
			"RRULE:FREQ=DAILY;COUNT=3",
			"END:VEVENT",
		]);
		const occ = occurrenceAt(
			zoned,
			"VEVENT",
			"20260602T070000Z" as RecurrenceKey,
			resolutionZone("America/New_York"),
		);
		expect(Option.map(occ, (o) => show(o.start))).toEqual(
			Option.some("2026-06-02T09:00:00+02:00[Europe/Berlin]"),
		);
	});
});

describe("recurrenceKeyFrom", () => {
	it("accepts each key form and rejects anything else", () => {
		expect(recurrenceKeyFrom("20260601")).toEqual(Option.some("20260601"));
		expect(recurrenceKeyFrom("20260601T090000Z")).toEqual(
			Option.some("20260601T090000Z"),
		);
		expect(recurrenceKeyFrom("20260231")).toEqual(Option.none());
		expect(recurrenceKeyFrom("2026-06-01")).toEqual(Option.none());
		expect(recurrenceKeyFrom("20260601T250000")).toEqual(Option.none());
	});
});
