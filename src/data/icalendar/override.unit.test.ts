// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Option } from "effect";
import { decodeICalendar, encodeICalComponent } from "./codec.ts";
import { occurrenceAt, recurrenceKeyFrom } from "./occurrences.ts";
import { deriveOverride } from "./override.ts";
import { UTC } from "./resolve-floating.ts";

const calendar = (...lines: Array<string>): string =>
	[
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//test//EN",
		"BEGIN:VEVENT",
		"UID:override@example.com",
		"DTSTAMP:20300101T000000Z",
		"SUMMARY:Standup",
		...lines,
		"END:VEVENT",
		"END:VCALENDAR",
		"",
	].join("\r\n");

/** The derived override for the instance at `key`, as content lines */
const overrideLines = async (
	text: string,
	key: string,
): Promise<ReadonlyArray<string>> => {
	const doc = await Effect.runPromise(decodeICalendar(text));
	const master = doc.root.components[0];
	const occurrence = Option.getOrThrow(
		occurrenceAt(
			doc.root,
			"VEVENT",
			Option.getOrThrow(recurrenceKeyFrom(key)),
			UTC,
		),
	);
	if (master === undefined) {
		throw new Error("fixture has no VEVENT");
	}
	const encoded = await Effect.runPromise(
		encodeICalComponent(deriveOverride(master, occurrence)),
	);
	return encoded.split("\r\n");
};

describe("deriveOverride", () => {
	it("writes the instance's times in the master's own zones, with a matching RECURRENCE-ID", async () => {
		const lines = await overrideLines(
			calendar(
				"DTSTART;TZID=Europe/Berlin:20300603T100000",
				"DTEND;TZID=America/New_York:20300603T050000",
				"RRULE:FREQ=WEEKLY;COUNT=4",
				"EXDATE;TZID=Europe/Berlin:20300617T100000",
			),
			"20300610T080000Z",
		);
		expect(lines).toContain("DTSTART;TZID=Europe/Berlin:20300610T100000");
		expect(lines).toContain("RECURRENCE-ID;TZID=Europe/Berlin:20300610T100000");
		expect(lines).toContain("DTEND;TZID=America/New_York:20300610T050000");
		expect(lines).toContain("SUMMARY:Standup");
		expect(lines.some((l) => l.startsWith("RRULE"))).toBe(false);
		expect(lines.some((l) => l.startsWith("EXDATE"))).toBe(false);
	});

	it("keeps an all-day series' DATE form", async () => {
		const lines = await overrideLines(
			calendar(
				"DTSTART;VALUE=DATE:20300603",
				"DTEND;VALUE=DATE:20300604",
				"RRULE:FREQ=DAILY;COUNT=3",
			),
			"20300604",
		);
		expect(lines).toContain("DTSTART;VALUE=DATE:20300604");
		expect(lines).toContain("RECURRENCE-ID;VALUE=DATE:20300604");
		expect(lines).toContain("DTEND;VALUE=DATE:20300605");
	});
});
