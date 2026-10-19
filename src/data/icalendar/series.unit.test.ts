// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Option } from "effect";
import type { IrComponent } from "#src/data/ir.ts";
import { decodeICalendar } from "./codec.ts";
import {
	editTargetOf,
	removeComponents,
	replaceComponent,
	seriesOf,
} from "./series.ts";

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

const summaryOf = (c: IrComponent): string =>
	String(c.properties.find((p) => p.name === "SUMMARY")?.value.value);

// Override listed before its master, as some clients write them
const overrideFirst = decode([
	"BEGIN:VEVENT",
	"UID:a",
	"RECURRENCE-ID:20260608T090000",
	"DTSTART:20260608T100000",
	"SUMMARY:moved",
	"END:VEVENT",
	"BEGIN:VTIMEZONE",
	"TZID:Europe/Berlin",
	"BEGIN:STANDARD",
	"DTSTART:19701025T030000",
	"TZOFFSETFROM:+0200",
	"TZOFFSETTO:+0100",
	"END:STANDARD",
	"END:VTIMEZONE",
	"BEGIN:VEVENT",
	"UID:a",
	"DTSTART:20260601T090000",
	"RRULE:FREQ=WEEKLY",
	"SUMMARY:master",
	"END:VEVENT",
]);

describe("seriesOf", () => {
	it("picks the component without RECURRENCE-ID as master regardless of order", () => {
		const series = seriesOf(overrideFirst, "VEVENT");
		expect(Option.map(series.master, summaryOf)).toEqual(Option.some("master"));
		expect(series.overrides.map(summaryOf)).toEqual(["moved"]);
	});

	it("has no master when only an override was received", () => {
		const orphan = decode([
			"BEGIN:VEVENT",
			"UID:a",
			"RECURRENCE-ID:20260608T090000",
			"DTSTART:20260608T100000",
			"SUMMARY:only",
			"END:VEVENT",
		]);
		expect(Option.isNone(seriesOf(orphan, "VEVENT").master)).toBe(true);
		expect(Option.map(editTargetOf(orphan, "VEVENT"), summaryOf)).toEqual(
			Option.some("only"),
		);
	});
});

describe("replaceComponent", () => {
	it("keeps siblings, their order and root properties", () => {
		const master = Option.getOrThrow(seriesOf(overrideFirst, "VEVENT").master);
		const edited: IrComponent = { ...master, properties: [] };
		const next = replaceComponent(overrideFirst, master, edited);
		expect(next.properties).toBe(overrideFirst.properties);
		expect(next.components.map((c) => c.name)).toEqual([
			"VEVENT",
			"VTIMEZONE",
			"VEVENT",
		]);
		expect(next.components[2]).toBe(edited);
		expect(next.components[0]).toBe(overrideFirst.components[0]);
	});
});

describe("removeComponents", () => {
	it("drops only the named components", () => {
		const { overrides } = seriesOf(overrideFirst, "VEVENT");
		const next = removeComponents(overrideFirst, overrides);
		expect(next.components.map((c) => c.name)).toEqual(["VTIMEZONE", "VEVENT"]);
	});
});
