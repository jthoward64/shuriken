// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Option } from "effect";
import { buildVeventComponent } from "./build-vevent.ts";
import { parseVeventToForm } from "./parse-vevent.ts";
import { emptyEventForm } from "./types.ts";

describe("buildVeventComponent / parseVeventToForm round-trip", () => {
	it("preserves an all-day event with weekly recurrence", () => {
		const form = {
			...emptyEventForm,
			summary: "Standup",
			description: "Daily team sync",
			location: "Zoom",
			categoriesCsv: "work, recurring",
			allDay: true,
			start: "2026-06-01",
			end: "2026-06-02",
			recurrenceFreq: "WEEKLY" as const,
			recurrenceCount: "10",
			recurrenceUntil: "",
		};
		const vevent = buildVeventComponent("evt-1", form);
		expect(Option.isSome(vevent)).toBe(true);
		const back = parseVeventToForm(Option.getOrThrow(vevent));
		expect(back.summary).toBe(form.summary);
		expect(back.description).toBe(form.description);
		expect(back.location).toBe(form.location);
		expect(back.categoriesCsv).toBe("work, recurring");
		expect(back.allDay).toBe(true);
		expect(back.start).toBe(form.start);
		expect(back.end).toBe(form.end);
		expect(back.recurrenceFreq).toBe("WEEKLY");
		expect(back.recurrenceCount).toBe("10");
	});

	it("preserves a timed event without recurrence", () => {
		const form = {
			...emptyEventForm,
			summary: "Lunch",
			allDay: false,
			start: "2026-06-01T12:30",
			end: "2026-06-01T13:30",
		};
		const vevent = buildVeventComponent("evt-2", form);
		expect(Option.isSome(vevent)).toBe(true);
		const back = parseVeventToForm(Option.getOrThrow(vevent));
		expect(back.allDay).toBe(false);
		expect(back.start).toBe(form.start);
		expect(back.end).toBe(form.end);
		expect(back.recurrenceFreq).toBe("");
	});

	it("returns none when DTSTART is malformed", () => {
		expect(
			Option.isNone(
				buildVeventComponent("evt-3", {
					...emptyEventForm,
					summary: "X",
					start: "garbage",
				}),
			),
		).toBe(true);
	});

	it("encodes RRULE UNTIL for date-only events", () => {
		const v = buildVeventComponent("evt-4", {
			...emptyEventForm,
			summary: "X",
			allDay: true,
			start: "2026-06-01",
			recurrenceFreq: "DAILY",
			recurrenceUntil: "2026-07-01",
		});
		const rrule = Option.getOrThrow(v).properties.find(
			(p) => p.name === "RRULE",
		);
		expect(rrule?.value).toMatchObject({
			type: "RECUR",
			value: "FREQ=DAILY;UNTIL=20260701",
		});
	});

	// RFC 5545 section 3.3.10: a floating DTSTART requires a floating UNTIL, so
	// the value carries no `Z`
	it("encodes RRULE UNTIL as floating local time for timed events", () => {
		const v = buildVeventComponent("evt-5", {
			...emptyEventForm,
			summary: "X",
			allDay: false,
			start: "2026-06-01T09:00",
			recurrenceFreq: "WEEKLY",
			recurrenceUntil: "2026-07-01T17:30",
		});
		const rrule = Option.getOrThrow(v).properties.find(
			(p) => p.name === "RRULE",
		);
		expect(rrule?.value).toMatchObject({
			type: "RECUR",
			value: "FREQ=WEEKLY;UNTIL=20260701T173000",
		});
	});

	// UNTIL is an inclusive bound on start times, so the final day keeps its occurrence
	it("bounds a date-only UNTIL at the series' start time on that day", () => {
		const v = buildVeventComponent("evt-6", {
			...emptyEventForm,
			summary: "X",
			allDay: false,
			start: "2026-06-01T09:00",
			recurrenceFreq: "DAILY",
			recurrenceUntil: "2026-07-01",
		});
		const rrule = Option.getOrThrow(v).properties.find(
			(p) => p.name === "RRULE",
		);
		expect(rrule?.value).toMatchObject({
			type: "RECUR",
			value: "FREQ=DAILY;UNTIL=20260701T090000",
		});
	});

	it("drops a malformed UNTIL rather than emitting an invalid RRULE", () => {
		const v = buildVeventComponent("evt-7", {
			...emptyEventForm,
			summary: "X",
			allDay: false,
			start: "2026-06-01T09:00",
			recurrenceFreq: "DAILY",
			recurrenceUntil: "not-a-date",
		});
		const rrule = Option.getOrThrow(v).properties.find(
			(p) => p.name === "RRULE",
		);
		expect(rrule?.value).toMatchObject({ type: "RECUR", value: "FREQ=DAILY" });
	});
});
