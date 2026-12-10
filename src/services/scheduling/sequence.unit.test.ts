// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect } from "effect";
import { decodeICalendar } from "#src/data/icalendar/codec.ts";
import type { IrDocument } from "#src/data/ir.ts";
import { reviseSequences } from "./sequence.ts";

const doc = (...vevents: ReadonlyArray<ReadonlyArray<string>>): IrDocument =>
	Effect.runSync(
		decodeICalendar(
			[
				"BEGIN:VCALENDAR",
				"VERSION:2.0",
				"PRODID:-//test//EN",
				...vevents.flatMap((lines) => [
					"BEGIN:VEVENT",
					"UID:seq@example.com",
					"DTSTAMP:20300101T000000Z",
					...lines,
					"END:VEVENT",
				]),
				"END:VCALENDAR",
				"",
			].join("\r\n"),
		),
	);

const sequences = (d: IrDocument): ReadonlyArray<unknown> =>
	d.root.components.map(
		(c) => c.properties.find((p) => p.name === "SEQUENCE")?.value,
	);

const master = (start: string, ...rest: ReadonlyArray<string>) => [
	`DTSTART:${start}`,
	"RRULE:FREQ=WEEKLY;COUNT=4",
	...rest,
];

describe("reviseSequences (RFC 5546 §2.1.4)", () => {
	it("raises SEQUENCE when the organizer moves the event without doing so", () => {
		const next = doc(master("20300603T100000", "SEQUENCE:2"));
		const revised = reviseSequences(
			doc(master("20300603T090000", "SEQUENCE:2")),
			next,
		);
		expect(sequences(revised)).toEqual([{ type: "INTEGER", value: 3 }]);
	});

	it("leaves a change to a property that does not unsettle attendees alone", () => {
		const next = doc(master("20300603T090000", "SUMMARY:Renamed"));
		expect(reviseSequences(doc(master("20300603T090000")), next)).toBe(next);
	});

	it("leaves a SEQUENCE the writer already raised", () => {
		const next = doc(master("20300603T100000", "SEQUENCE:1"));
		expect(reviseSequences(doc(master("20300603T090000")), next)).toBe(next);
	});

	it("starts a new override above the master it reschedules", () => {
		const revised = reviseSequences(
			doc(master("20300603T090000", "SEQUENCE:4")),
			doc(master("20300603T090000", "SEQUENCE:4"), [
				"RECURRENCE-ID:20300610T090000",
				"DTSTART:20300610T110000",
			]),
		);
		expect(sequences(revised)).toEqual([
			{ type: "INTEGER", value: 4 },
			{ type: "INTEGER", value: 5 },
		]);
	});

	it("treats reordered properties as no change", () => {
		const next = doc(["RRULE:FREQ=WEEKLY;COUNT=4", "DTSTART:20300603T090000"]);
		expect(reviseSequences(doc(master("20300603T090000")), next)).toBe(next);
	});
});
