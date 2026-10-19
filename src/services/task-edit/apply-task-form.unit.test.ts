// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Option } from "effect";
import { Temporal } from "temporal-polyfill";
import {
	decodeICalendar,
	encodeICalComponent,
} from "#src/data/icalendar/codec.ts";
import type { IrComponent } from "#src/data/ir.ts";
import { applyTaskForm } from "./apply-task-form.ts";
import { buildVtodoComponent } from "./build-vtodo.ts";
import { parseVtodoToForm } from "./parse-vtodo.ts";
import { emptyTaskForm } from "./types.ts";

const decodeVtodo = (body: ReadonlyArray<string>): IrComponent => {
	const root = Effect.runSync(
		decodeICalendar(
			[
				"BEGIN:VCALENDAR",
				"VERSION:2.0",
				"PRODID:test",
				"BEGIN:VTODO",
				...body,
				"END:VTODO",
				"END:VCALENDAR",
				"",
			].join("\r\n"),
		),
	).root;
	const [vtodo] = root.components;
	if (vtodo === undefined) {
		throw new Error("no VTODO");
	}
	return vtodo;
};

const lines = (c: IrComponent): ReadonlyArray<string> =>
	Effect.runSync(encodeICalComponent(c))
		.replaceAll("\r\n ", "")
		.split("\r\n")
		.filter((l) => l !== "");

const stored = decodeVtodo([
	"UID:t@example.com",
	"SUMMARY:File taxes",
	"DTSTART;TZID=Europe/Berlin:20260601T090000",
	"DUE;TZID=Europe/Berlin:20260601T170000",
	"RRULE:FREQ=MONTHLY;BYMONTHDAY=1;COUNT=3",
	"STATUS:NEEDS-ACTION",
	"X-APPLE-SORT-ORDER:5",
]);

describe("applyTaskForm", () => {
	it("leaves an unchanged form's task exactly as stored", () => {
		const out = Option.getOrThrow(
			applyTaskForm(stored, parseVtodoToForm(stored), Option.none()),
		);
		expect(lines(out.component)).toEqual(lines(stored));
	});

	it("touches only status fields when a task is completed", () => {
		const completedAt = Temporal.ZonedDateTime.from(
			"2026-06-02T10:00:00+00:00[UTC]",
		);
		const form = parseVtodoToForm(stored);
		const out = Option.getOrThrow(
			applyTaskForm(
				stored,
				{ ...form, status: "COMPLETED", percentComplete: "100" },
				Option.some(completedAt),
			),
		);
		const after = lines(out.component);
		expect(after).toContain("STATUS:COMPLETED");
		expect(after).toContain("COMPLETED:20260602T100000Z");
		expect(after).toContain("PERCENT-COMPLETE:100");
		expect(after).toContain("DTSTART;TZID=Europe/Berlin:20260601T090000");
		expect(after).toContain("RRULE:FREQ=MONTHLY;BYMONTHDAY=1;COUNT=3");
		expect(after).toContain("X-APPLE-SORT-ORDER:5");
	});
});

describe("buildVtodoComponent", () => {
	// RFC 5545 section 3.3.10: a floating DTSTART needs a floating UNTIL
	it("writes a floating UNTIL for a floating task, keeping the last day", () => {
		const v = Option.getOrThrow(
			buildVtodoComponent(
				"t",
				{
					...emptyTaskForm,
					summary: "X",
					start: "2026-06-01T09:00",
					recurrenceFreq: "DAILY",
					recurrenceUntil: "2026-06-05",
				},
				Option.none(),
			),
		);
		expect(lines(v)).toContain("RRULE:FREQ=DAILY;UNTIL=20260605T090000");
	});
});
