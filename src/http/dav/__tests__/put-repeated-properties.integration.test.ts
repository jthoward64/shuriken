// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { mkcol, put, singleUser } from "#src/testing/script-runner/fixtures.ts";
import { runScript } from "#src/testing/script-runner/runner.ts";

const COLLECTION = "/dav/principals/test/cal/repeated/";
const ICS = "text/calendar; charset=utf-8";

const calendar = (component: string): string =>
	[
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//shuriken//test//EN",
		component,
		"END:VCALENDAR",
		"",
	].join("\r\n");

// RFC 5545 section 3.6.3 lets DESCRIPTION occur more than once in a VJOURNAL
const journal = calendar(
	[
		"BEGIN:VJOURNAL",
		"UID:repeated-journal@example.com",
		"DTSTAMP:20260105T100000Z",
		"DTSTART;VALUE=DATE:20260105",
		"DESCRIPTION:first entry",
		"DESCRIPTION:second entry",
		"END:VJOURNAL",
	].join("\r\n"),
);

const eventWithTwoSummaries = calendar(
	[
		"BEGIN:VEVENT",
		"UID:repeated-summary@example.com",
		"DTSTAMP:20260105T100000Z",
		"DTSTART:20260105T100000Z",
		"DTEND:20260105T110000Z",
		"SUMMARY:first",
		"SUMMARY:second",
		"END:VEVENT",
	].join("\r\n"),
);

describe("PUT of a component with a repeated indexed property", () => {
	it("stores it", async () => {
		const results = await runScript(
			[
				mkcol(COLLECTION, { as: "test", expect: { status: 201 } }),
				put(`${COLLECTION}journal.ics`, journal, ICS, {
					as: "test",
					expect: { status: 201 },
				}),
				put(`${COLLECTION}event.ics`, eventWithTwoSummaries, ICS, {
					as: "test",
					expect: { status: 201 },
				}),
			],
			singleUser(),
		);
		for (const result of results) {
			expect(result.failures, result.step.name).toEqual([]);
		}
	});
});
