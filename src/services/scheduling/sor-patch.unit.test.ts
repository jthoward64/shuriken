// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect } from "effect";
import { decodeICalendar } from "#src/data/icalendar/codec.ts";
import type { IrComponent } from "#src/data/ir.ts";
import { extractReplies } from "./itip-extract.ts";
import { applyReplyToSor } from "./sor-patch.ts";

const calendar = (method: string, lines: ReadonlyArray<string>): string =>
	[
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//test//EN",
		...(method ? [`METHOD:${method}`] : []),
		"BEGIN:VEVENT",
		"UID:reply@example.com",
		"DTSTAMP:20300101T000000Z",
		"DTSTART:20300601T100000Z",
		"ORGANIZER:mailto:alice@example.com",
		...lines,
		"END:VEVENT",
		"END:VCALENDAR",
		"",
	].join("\r\n");

const organizerCopy = calendar("", [
	"ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:bob@example.com",
	"ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:carol@example.com",
]);

const decodeRoot = (text: string): Promise<IrComponent> =>
	Effect.runPromise(decodeICalendar(text)).then((doc) => doc.root);

/** Apply a REPLY to the organizer copy and return each attendee's parameters by address */
const applyReply = async (
	replyLines: ReadonlyArray<string>,
): Promise<ReadonlyMap<string, ReadonlyMap<string, string>>> => {
	const reply = await Effect.runPromise(
		decodeICalendar(calendar("REPLY", replyLines)),
	);
	const patched = applyReplyToSor(
		await decodeRoot(organizerCopy),
		extractReplies(reply),
	);
	const event = patched.components.find((c) => c.name === "VEVENT");
	return new Map(
		(event?.properties ?? []).flatMap((p) =>
			p.name === "ATTENDEE" && p.value.type === "CAL_ADDRESS"
				? [
						[
							p.value.value,
							new Map(p.parameters.map((pa) => [pa.name, pa.value])),
						] as const,
					]
				: [],
		),
	);
};

describe("applyReplyToSor (RFC 6638 §4.2)", () => {
	it("records 2.0 when the reply carries no REQUEST-STATUS", async () => {
		const params = await applyReply([
			"ATTENDEE;PARTSTAT=ACCEPTED:mailto:bob@example.com",
		]);
		expect(params.get("mailto:bob@example.com")?.get("PARTSTAT")).toBe(
			"ACCEPTED",
		);
		expect(params.get("mailto:bob@example.com")?.get("SCHEDULE-STATUS")).toBe(
			"2.0",
		);
	});

	it("records the reply's REQUEST-STATUS codes, comma-separated", async () => {
		const params = await applyReply([
			"REQUEST-STATUS:2.0;Success",
			"REQUEST-STATUS:2.4;Unsupported parameter ignored;X-FOO",
			"ATTENDEE;PARTSTAT=TENTATIVE:mailto:bob@example.com",
		]);
		expect(params.get("mailto:bob@example.com")?.get("SCHEDULE-STATUS")).toBe(
			"2.0,2.4",
		);
	});

	it("ignores a malformed REQUEST-STATUS", async () => {
		const params = await applyReply([
			"REQUEST-STATUS:not-a-code;Oops",
			"ATTENDEE;PARTSTAT=DECLINED:mailto:bob@example.com",
		]);
		expect(params.get("mailto:bob@example.com")?.get("SCHEDULE-STATUS")).toBe(
			"2.0",
		);
	});

	it("leaves attendees absent from the reply untouched", async () => {
		const params = await applyReply([
			"ATTENDEE;PARTSTAT=ACCEPTED:mailto:bob@example.com",
		]);
		expect(params.get("mailto:carol@example.com")?.get("PARTSTAT")).toBe(
			"NEEDS-ACTION",
		);
		expect(params.get("mailto:carol@example.com")?.has("SCHEDULE-STATUS")).toBe(
			false,
		);
	});
});
