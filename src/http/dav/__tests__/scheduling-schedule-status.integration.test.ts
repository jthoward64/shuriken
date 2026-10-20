// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { get, put, twoUsers } from "#src/testing/script-runner/fixtures.ts";
import { runScript } from "#src/testing/script-runner/runner.ts";

const LINE_BREAK = /\r?\n/u;
const ALICE_CAL = "/dav/principals/alice/cal/primary/";

const invite = [
	"BEGIN:VCALENDAR",
	"VERSION:2.0",
	"PRODID:-//test//EN",
	"BEGIN:VEVENT",
	"UID:schedule-status-probe@example.com",
	"DTSTART:20300601T100000Z",
	"DTEND:20300601T110000Z",
	"SUMMARY:schedule-status probe",
	"ORGANIZER:mailto:alice@example.com",
	"ATTENDEE;PARTSTAT=ACCEPTED:mailto:alice@example.com",
	"ATTENDEE;RSVP=TRUE;PARTSTAT=NEEDS-ACTION:mailto:bob@example.com",
	"ATTENDEE;RSVP=TRUE;PARTSTAT=NEEDS-ACTION:mailto:carol@external.test",
	"END:VEVENT",
	"END:VCALENDAR",
	"",
].join("\r\n");

/** The unfolded ATTENDEE line for an address (RFC 5545 §3.1) */
const attendeeLine = (body: string, address: string): string | undefined =>
	body
		.replace(/\r?\n[ \t]/gu, "")
		.split(LINE_BREAK)
		.find((l) => l.startsWith("ATTENDEE") && l.includes(address));

describe("SCHEDULE-STATUS on the organizer's copy (RFC 6638 §3.2.9)", () => {
	it("records delivered for an on-server attendee and pending for an off-server one", async () => {
		const results = await runScript(
			[
				put(`${ALICE_CAL}status.ics`, invite, "text/calendar; charset=utf-8", {
					as: "alice",
					expect: { status: 201 },
				}),
				get(`${ALICE_CAL}status.ics`, {
					as: "alice",
					name: "GET organizer copy",
					expect: { status: 200 },
				}),
			],
			twoUsers(),
		);

		for (const result of results) {
			expect(result.failures, result.step.name).toEqual([]);
		}

		const body = results[1]?.body ?? "";
		expect(attendeeLine(body, "bob@example.com")).toContain(
			"SCHEDULE-STATUS=1.2",
		);
		expect(attendeeLine(body, "carol@external.test")).toContain(
			"SCHEDULE-STATUS=1.0",
		);
		expect(attendeeLine(body, "alice@example.com")).not.toContain(
			"SCHEDULE-STATUS",
		);
	});
});
