// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect } from "effect";
import { decodeICalendar } from "#src/data/icalendar/codec.ts";
import { UTC } from "#src/data/icalendar/resolve-floating.ts";
import type { IrComponent } from "#src/data/ir.ts";
import { cancelInstances, mergeOrganizerUpdate } from "./attendee-merge.ts";

const BOB = "mailto:bob@example.com";

const calendar = (
	...parts: ReadonlyArray<ReadonlyArray<string>>
): IrComponent =>
	Effect.runSync(
		decodeICalendar(
			[
				"BEGIN:VCALENDAR",
				"VERSION:2.0",
				"PRODID:-//test//EN",
				...parts.flatMap((lines) => [
					"BEGIN:VEVENT",
					"UID:merge@example.com",
					"DTSTAMP:20300101T000000Z",
					...lines,
					"END:VEVENT",
				]),
				"END:VCALENDAR",
				"",
			].join("\r\n"),
		),
	).root;

const master = (start: string, ...rest: ReadonlyArray<string>) => [
	`DTSTART:${start}`,
	"RRULE:FREQ=WEEKLY;COUNT=4",
	"ORGANIZER:mailto:dave@remote.test",
	...rest,
];

const attendee = (partstat: string) => `ATTENDEE;PARTSTAT=${partstat}:${BOB}`;

const alarm = [
	"BEGIN:VALARM",
	"ACTION:DISPLAY",
	"DESCRIPTION:mine",
	"TRIGGER:-PT10M",
	"END:VALARM",
];

const partstatIn = (c: IrComponent | undefined) =>
	c?.properties
		.find((p) => p.name === "ATTENDEE")
		?.parameters.find((pa) => pa.name === "PARTSTAT")?.value;

const vevents = (r: IrComponent) =>
	r.components.filter((c) => c.name === "VEVENT");

const has = (c: IrComponent | undefined, name: string) =>
	c?.properties.some((p) => p.name === name) ?? false;

describe("mergeOrganizerUpdate (RFC 6638 §4.1)", () => {
	it("keeps the attendee's answer, alarm and TRANSP through an update that does not reschedule", () => {
		const merged = mergeOrganizerUpdate(
			calendar(
				master(
					"20300603T090000Z",
					attendee("ACCEPTED"),
					"TRANSP:TRANSPARENT",
					...alarm,
				),
			),
			calendar(
				master("20300603T090000Z", attendee("NEEDS-ACTION"), "SUMMARY:Renamed"),
			),
			BOB,
		);
		const [m] = vevents(merged);
		expect(partstatIn(m)).toBe("ACCEPTED");
		expect(has(m, "SUMMARY")).toBe(true);
		expect(has(m, "TRANSP")).toBe(true);
		expect(m?.components.map((c) => c.name)).toEqual(["VALARM"]);
	});

	it("takes the organizer's PARTSTAT when the update reschedules (RFC 6638 §3.2.8)", () => {
		const merged = mergeOrganizerUpdate(
			calendar(master("20300603T090000Z", attendee("ACCEPTED"))),
			calendar(master("20300603T100000Z", attendee("NEEDS-ACTION"))),
			BOB,
		);
		expect(partstatIn(vevents(merged)[0])).toBe("NEEDS-ACTION");
	});

	it("keeps the series when the organizer sends one occurrence", () => {
		const merged = mergeOrganizerUpdate(
			calendar(master("20300603T090000Z", attendee("ACCEPTED"))),
			calendar([
				"RECURRENCE-ID:20300610T090000Z",
				"DTSTART:20300610T110000Z",
				attendee("NEEDS-ACTION"),
			]),
			BOB,
		);
		const [m, o] = vevents(merged);
		expect(has(m, "RRULE")).toBe(true);
		expect(has(o, "RECURRENCE-ID")).toBe(true);
	});

	it("drops overrides the organizer's whole view no longer has", () => {
		const merged = mergeOrganizerUpdate(
			calendar(master("20300603T090000Z"), [
				"RECURRENCE-ID:20300610T090000Z",
				"DTSTART:20300610T110000Z",
			]),
			calendar(master("20300603T090000Z")),
			BOB,
		);
		expect(vevents(merged).length).toBe(1);
	});
});

describe("cancelInstances (RFC 5546 §3.2.5)", () => {
	it("cancels only the named occurrence, as a new override", () => {
		const after = cancelInstances(
			calendar(master("20300603T090000Z")),
			calendar(["RECURRENCE-ID:20300610T090000Z", "DTSTART:20300610T090000Z"]),
			UTC,
		);
		const [m, o] = vevents(after);
		expect(has(m, "STATUS")).toBe(false);
		expect(o?.properties.find((p) => p.name === "STATUS")?.value).toMatchObject(
			{ value: "CANCELLED" },
		);
	});

	it("cancels everything when the CANCEL names the master", () => {
		const after = cancelInstances(
			calendar(master("20300603T090000Z")),
			calendar(["DTSTART:20300603T090000Z"]),
			UTC,
		);
		expect(
			vevents(after)[0]?.properties.find((p) => p.name === "STATUS")?.value,
		).toMatchObject({ value: "CANCELLED" });
	});

	it("leaves the copy alone for an occurrence the series never has", () => {
		const stored = calendar(master("20300603T090000Z"));
		expect(
			cancelInstances(
				stored,
				calendar([
					"RECURRENCE-ID:20300611T090000Z",
					"DTSTART:20300611T090000Z",
				]),
				UTC,
			),
		).toBe(stored);
	});
});
