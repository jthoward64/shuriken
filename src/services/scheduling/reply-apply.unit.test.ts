// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Option } from "effect";
import { decodeICalendar } from "#src/data/icalendar/codec.ts";
import { UTC } from "#src/data/icalendar/resolve-floating.ts";
import type { IrComponent } from "#src/data/ir.ts";
import { replyComponents } from "./itip-extract.ts";
import { applyReply } from "./reply-apply.ts";

const BERLIN_SERIES = [
	"BEGIN:VEVENT",
	"UID:series@example.com",
	"DTSTAMP:20300101T000000Z",
	"DTSTART;TZID=Europe/Berlin:20300603T100000",
	"DTEND;TZID=Europe/Berlin:20300603T110000",
	"RRULE:FREQ=WEEKLY;COUNT=4",
	"ORGANIZER:mailto:alice@example.com",
	"ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:bob@example.com",
	"ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:carol@example.com",
	"END:VEVENT",
	// The second instance, moved to noon; carol already answered it
	"BEGIN:VEVENT",
	"UID:series@example.com",
	"DTSTAMP:20300101T000000Z",
	"RECURRENCE-ID;TZID=Europe/Berlin:20300610T100000",
	"DTSTART;TZID=Europe/Berlin:20300610T120000",
	"DTEND;TZID=Europe/Berlin:20300610T130000",
	"ORGANIZER:mailto:alice@example.com",
	"ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:bob@example.com",
	"ATTENDEE;PARTSTAT=TENTATIVE:mailto:carol@example.com",
	"END:VEVENT",
];

const calendar = (method: string, components: ReadonlyArray<string>): string =>
	[
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//test//EN",
		...(method ? [`METHOD:${method}`] : []),
		...components,
		"END:VCALENDAR",
		"",
	].join("\r\n");

// One REPLY VEVENT from carol unless the lines name another attendee
const replyEvent = (lines: ReadonlyArray<string>): ReadonlyArray<string> => [
	"BEGIN:VEVENT",
	"UID:series@example.com",
	"DTSTAMP:20300102T000000Z",
	"ORGANIZER:mailto:alice@example.com",
	...lines,
	"END:VEVENT",
];

const decodeRoot = async (text: string): Promise<IrComponent> =>
	(await Effect.runPromise(decodeICalendar(text))).root;

const organizerCopy = (): Promise<IrComponent> =>
	decodeRoot(calendar("", BERLIN_SERIES));

/** The organizer's copy after every component of a REPLY, absent when any answered nothing */
const applyAll = async (
	replyLines: ReadonlyArray<string>,
): Promise<Option.Option<IrComponent>> => {
	const reply = await Effect.runPromise(
		decodeICalendar(calendar("REPLY", replyEvent(replyLines))),
	);
	const start = await organizerCopy();
	return replyComponents(reply).reduce(
		(acc, rc) => Option.flatMap(acc, (root) => applyReply(root, rc, UTC)),
		Option.some(start),
	);
};

const recurrenceIdOf = (c: IrComponent): string | undefined => {
	const p = c.properties.find((x) => x.name === "RECURRENCE-ID");
	return p?.value.type === "DATE_TIME" ? p.value.value.toString() : undefined;
};

const master = (root: IrComponent): IrComponent | undefined =>
	root.components.find((c) => recurrenceIdOf(c) === undefined);

const overrideOn = (root: IrComponent, date: string): IrComponent | undefined =>
	root.components.find((c) => recurrenceIdOf(c)?.startsWith(date));

const param = (
	comp: IrComponent | undefined,
	attendee: string,
	name: string,
): string | undefined =>
	comp?.properties
		.find(
			(p) =>
				p.name === "ATTENDEE" &&
				p.value.type === "CAL_ADDRESS" &&
				p.value.value === `mailto:${attendee}`,
		)
		?.parameters.find((pa) => pa.name === name)?.value;

describe("applyReply (RFC 5546 §2.1.5, RFC 6638 §4.2)", () => {
	it("answers the master only when the reply has no RECURRENCE-ID", async () => {
		const out = Option.getOrThrow(
			await applyAll(["ATTENDEE;PARTSTAT=ACCEPTED:mailto:carol@example.com"]),
		);
		expect(param(master(out), "carol@example.com", "PARTSTAT")).toBe(
			"ACCEPTED",
		);
		expect(param(master(out), "carol@example.com", "SCHEDULE-STATUS")).toBe(
			"2.0",
		);
		expect(
			param(overrideOn(out, "2030-06-10"), "carol@example.com", "PARTSTAT"),
		).toBe("TENTATIVE");
		expect(param(master(out), "bob@example.com", "PARTSTAT")).toBe(
			"NEEDS-ACTION",
		);
	});

	it("records the reply's REQUEST-STATUS codes, comma-separated", async () => {
		const out = Option.getOrThrow(
			await applyAll([
				"REQUEST-STATUS:2.0;Success",
				"REQUEST-STATUS:2.4;Unsupported parameter ignored;X-FOO",
				"ATTENDEE;PARTSTAT=ACCEPTED:mailto:carol@example.com",
			]),
		);
		expect(param(master(out), "carol@example.com", "SCHEDULE-STATUS")).toBe(
			"2.0,2.4",
		);
	});

	it("ignores a malformed REQUEST-STATUS", async () => {
		const out = Option.getOrThrow(
			await applyAll([
				"REQUEST-STATUS:not-a-code;Oops",
				"ATTENDEE;PARTSTAT=DECLINED:mailto:carol@example.com",
			]),
		);
		expect(param(master(out), "carol@example.com", "SCHEDULE-STATUS")).toBe(
			"2.0",
		);
	});

	it("answers an existing override named in UTC, leaving the master alone", async () => {
		const out = Option.getOrThrow(
			await applyAll([
				"RECURRENCE-ID:20300610T080000Z",
				"ATTENDEE;PARTSTAT=DECLINED:mailto:carol@example.com",
			]),
		);
		expect(
			param(overrideOn(out, "2030-06-10"), "carol@example.com", "PARTSTAT"),
		).toBe("DECLINED");
		expect(param(master(out), "carol@example.com", "PARTSTAT")).toBe(
			"NEEDS-ACTION",
		);
	});

	it("answers a generated instance through a new override", async () => {
		const out = Option.getOrThrow(
			await applyAll([
				"RECURRENCE-ID;TZID=Europe/Berlin:20300617T100000",
				"ATTENDEE;PARTSTAT=DECLINED:mailto:carol@example.com",
			]),
		);
		const added = overrideOn(out, "2030-06-17");
		expect(out.components.length).toBe(3);
		expect(param(added, "carol@example.com", "PARTSTAT")).toBe("DECLINED");
		expect(param(added, "bob@example.com", "PARTSTAT")).toBe("NEEDS-ACTION");
		expect(added?.properties.some((p) => p.name === "RRULE")).toBe(false);
		expect(param(master(out), "carol@example.com", "PARTSTAT")).toBe(
			"NEEDS-ACTION",
		);
	});

	it("ignores a RECURRENCE-ID that is not an instance of the series", async () => {
		expect(
			Option.isNone(
				await applyAll([
					"RECURRENCE-ID;TZID=Europe/Berlin:20300611T100000",
					"ATTENDEE;PARTSTAT=DECLINED:mailto:carol@example.com",
				]),
			),
		).toBe(true);
	});

	it("ignores an attendee who is not on the organizer's copy", async () => {
		expect(
			Option.isNone(
				await applyAll(["ATTENDEE;PARTSTAT=ACCEPTED:mailto:dave@example.com"]),
			),
		).toBe(true);
	});
});
