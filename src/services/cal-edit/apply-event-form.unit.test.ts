// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Option } from "effect";
import {
	decodeICalendar,
	encodeICalComponent,
} from "#src/data/icalendar/codec.ts";
import type { IrComponent } from "#src/data/ir.ts";
import { applyEventForm } from "./apply-event-form.ts";
import type { AppliedEdit } from "./ical-form.ts";
import { parseVeventToForm } from "./parse-vevent.ts";
import type { EventFormData } from "./types.ts";

const decodeVevent = (body: ReadonlyArray<string>): IrComponent => {
	const root = Effect.runSync(
		decodeICalendar(
			[
				"BEGIN:VCALENDAR",
				"VERSION:2.0",
				"PRODID:test",
				"BEGIN:VEVENT",
				...body,
				"END:VEVENT",
				"END:VCALENDAR",
				"",
			].join("\r\n"),
		),
	).root;
	const [vevent] = root.components;
	if (vevent === undefined) {
		throw new Error("no VEVENT");
	}
	return vevent;
};

const lines = (c: IrComponent): ReadonlyArray<string> =>
	Effect.runSync(encodeICalComponent(c))
		.replaceAll("\r\n ", "")
		.split("\r\n")
		.filter((l) => l !== "");

const edit = (
	original: IrComponent,
	change: (form: EventFormData) => EventFormData,
): AppliedEdit =>
	Option.getOrThrow(
		applyEventForm(original, change(parseVeventToForm(original))),
	);

// Shaped like an event another client wrote: a TZID, DURATION, a rich RRULE, attendee state and an alarm
const foreign = decodeVevent([
	"UID:abc@example.com",
	"DTSTAMP:20260101T000000Z",
	"SEQUENCE:2",
	"SUMMARY;LANGUAGE=en:Planning",
	"DESCRIPTION:Agenda",
	"DTSTART;TZID=America/New_York:20260601T090000",
	"DURATION:PT1H",
	"RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20260731T130000Z",
	"EXDATE;TZID=America/New_York:20260615T090000",
	"ORGANIZER;CN=Alice:mailto:alice@example.com",
	"ATTENDEE;CN=Bob;PARTSTAT=ACCEPTED:mailto:bob@example.com",
	"X-CUSTOM:kept",
	"BEGIN:VALARM",
	"ACTION:DISPLAY",
	"TRIGGER:-PT15M",
	"DESCRIPTION:Reminder",
	"END:VALARM",
]);

describe("applyEventForm", () => {
	it("leaves an unchanged form's event exactly as stored", () => {
		const out = edit(foreign, (f) => f);
		expect(lines(out.component)).toEqual(lines(foreign));
		expect(out.dropOverrides).toBe(false);
	});

	it("rewrites only the field that changed", () => {
		const out = edit(foreign, (f) => ({ ...f, summary: "Retro" }));
		const after = lines(out.component);
		expect(after).toContain("SUMMARY:Retro");
		expect(after).not.toContain("SUMMARY;LANGUAGE=en:Planning");
		const unchanged = lines(foreign).filter((l) => !l.startsWith("SUMMARY"));
		for (const line of unchanged) {
			expect(after).toContain(line);
		}
	});

	it("keeps the TZID and the rule's other parts when the start moves", () => {
		const out = edit(foreign, (f) => ({
			...f,
			start: "2026-06-01T10:00",
			end: "2026-06-01T11:30",
		}));
		const after = lines(out.component);
		expect(after).toContain("DTSTART;TZID=America/New_York:20260601T100000");
		expect(after).toContain("DTEND;TZID=America/New_York:20260601T113000");
		expect(after.some((l) => l.startsWith("DURATION"))).toBe(false);
		// UNTIL re-anchored to the new start time on the same day, in UTC
		expect(after).toContain(
			"RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20260731T140000Z",
		);
		expect(after).toContain("EXDATE;TZID=America/New_York:20260615T090000");
	});

	it("swaps only the bound when the repeat count changes", () => {
		const out = edit(foreign, (f) => ({
			...f,
			recurrenceCount: "5",
			recurrenceUntil: "",
		}));
		expect(lines(out.component)).toContain(
			"RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=5",
		);
		expect(out.dropOverrides).toBe(false);
	});

	it("drops the pattern and its exceptions when repeating is turned off", () => {
		const out = edit(foreign, (f) => ({ ...f, recurrenceFreq: "" }));
		const after = lines(out.component);
		expect(after.some((l) => l.startsWith("RRULE"))).toBe(false);
		expect(after.some((l) => l.startsWith("EXDATE"))).toBe(false);
		expect(out.dropOverrides).toBe(true);
	});

	it("keeps an existing attendee's state when another is invited", () => {
		const out = edit(foreign, (f) => ({
			...f,
			attendees: [...f.attendees, "carol@example.com"],
		}));
		const after = lines(out.component);
		expect(after).toContain(
			"ATTENDEE;CN=Bob;PARTSTAT=ACCEPTED:mailto:bob@example.com",
		);
		expect(
			after.some(
				(l) =>
					l.includes("PARTSTAT=NEEDS-ACTION") &&
					l.endsWith("mailto:carol@example.com"),
			),
		).toBe(true);
		expect(after).toContain("ORGANIZER;CN=Alice:mailto:alice@example.com");
	});

	it("writes a moved UTC event back in UTC", () => {
		const utc = decodeVevent([
			"UID:u",
			"DTSTART:20260601T150000Z",
			"DTEND:20260601T160000Z",
			"SUMMARY:Call",
		]);
		const form = parseVeventToForm(utc);
		expect(form.timeZone).toBe("UTC");
		expect(form.start).toBe("2026-06-01T15:00");
		const out = edit(utc, (f) => ({ ...f, start: "2026-06-01T15:30" }));
		expect(lines(out.component)).toContain("DTSTART:20260601T153000Z");
	});

	it("reads a UTC UNTIL as the date it falls on in the event's zone", () => {
		const late = decodeVevent([
			"UID:l",
			"DTSTART;TZID=America/Los_Angeles:20260601T200000",
			"RRULE:FREQ=DAILY;UNTIL=20260611T030000Z",
		]);
		expect(parseVeventToForm(late).recurrenceUntil).toBe("2026-06-10");
	});

	it("treats a blank all-day end and an explicit one-day end as the same", () => {
		const oneDay = decodeVevent([
			"UID:d@example.com",
			"SUMMARY:Holiday",
			"DTSTART;VALUE=DATE:20260601",
			"DTEND;VALUE=DATE:20260602",
		]);
		const out = edit(oneDay, (f) => ({ ...f, end: "" }));
		expect(lines(out.component)).toEqual(lines(oneDay));
	});
});
