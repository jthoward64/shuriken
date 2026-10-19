// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Option } from "effect";
import { Temporal } from "temporal-polyfill";
import type { RecurrenceKey } from "#src/data/icalendar/occurrences.ts";
import {
	type CalendarEventView,
	eventAccessOf,
	expansionWindow,
	toFullCalendarEvent,
} from "./collect-events.ts";

const base: CalendarEventView = {
	id: "evt-1",
	instanceId: "evt-1",
	recurrenceId: Option.none(),
	title: "Standup",
	start: {
		kind: "floating",
		value: Temporal.PlainDateTime.from("2026-06-01T09:00"),
	},
	end: Option.some({
		kind: "floating",
		value: Temporal.PlainDateTime.from("2026-06-01T09:30"),
	}),
	rruleRaw: Option.none(),
	description: "",
	location: "",
	categoriesCsv: "",
};

const FULL = { readable: true, writable: true };

describe("toFullCalendarEvent", () => {
	it("sends floating times without an offset so they show as wall time", () => {
		const fc = toFullCalendarEvent(base, FULL);
		expect(fc.start).toBe("2026-06-01T09:00:00");
		expect(fc.end).toBe("2026-06-01T09:30:00");
		expect(fc.allDay).toBe(false);
		expect(fc.extendedProps.recurring).toBe(false);
		expect(fc.extendedProps.recurrenceId).toBeNull();
	});

	it("sends zoned times with their offset so the browser converts them", () => {
		const fc = toFullCalendarEvent(
			{
				...base,
				start: {
					kind: "zoned",
					value: Temporal.ZonedDateTime.from(
						"2026-06-01T09:00:00-04:00[America/New_York]",
					),
				},
				end: Option.none(),
			},
			FULL,
		);
		expect(fc.start).toBe("2026-06-01T09:00:00-04:00");
		expect(fc.end).toBeNull();
	});

	it("marks an occurrence of a series and carries its instance and slot", () => {
		const fc = toFullCalendarEvent(
			{
				...base,
				id: "evt-1:20260601T090000",
				recurrenceId: Option.some("20260601T090000" as RecurrenceKey),
				rruleRaw: Option.some("FREQ=WEEKLY"),
			},
			FULL,
		);
		expect(fc.id).toBe("evt-1:20260601T090000");
		expect(fc.extendedProps.instanceId).toBe("evt-1");
		expect(fc.extendedProps.recurrenceId).toBe("20260601T090000");
		expect(fc.extendedProps.recurring).toBe(true);
	});

	it("sends all-day occurrences as dates", () => {
		const fc = toFullCalendarEvent(
			{
				...base,
				start: { kind: "date", value: Temporal.PlainDate.from("2026-06-01") },
				end: Option.some({
					kind: "date",
					value: Temporal.PlainDate.from("2026-06-02"),
				}),
			},
			FULL,
		);
		expect(fc.allDay).toBe(true);
		expect(fc.start).toBe("2026-06-01");
		expect(fc.end).toBe("2026-06-02");
	});
});

describe("eventAccessOf", () => {
	it("reads access from an expanded privilege set", () => {
		expect(eventAccessOf(["DAV:read", "DAV:write-content"])).toEqual(FULL);
		expect(eventAccessOf(["CALDAV:read-free-busy"])).toEqual({
			readable: false,
			writable: false,
		});
	});
});

describe("expansionWindow", () => {
	const at = (iso: string) => Temporal.Instant.from(iso);

	it("keeps a normal range", () => {
		const w = expansionWindow(
			at("2026-06-01T00:00:00Z"),
			at("2026-07-01T00:00:00Z"),
		);
		expect(w.end.toString()).toBe("2026-07-01T00:00:00Z");
	});

	it("caps a range wider than 400 days", () => {
		const w = expansionWindow(
			at("2026-01-01T00:00:00Z"),
			at("2036-01-01T00:00:00Z"),
		);
		expect(w.end.toString()).toBe("2027-02-05T00:00:00Z");
	});

	it("fills a missing end from the start", () => {
		const w = expansionWindow(at("2026-01-01T00:00:00Z"), null);
		expect(w.end.toString()).toBe("2027-01-02T00:00:00Z");
	});
});
