// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
	del,
	get,
	propfind,
	put,
	twoUsers,
} from "#src/testing/script-runner/fixtures.ts";
import { runScript, stepFailures } from "#src/testing/script-runner/runner.ts";
import type { ScriptStepResult } from "#src/testing/script-runner/types.ts";

const ICS_HREF = /<[A-Za-z]*:?href>([^<]*\.ics)<\/[A-Za-z]*:?href>/u;
const UNFOLD = /\r?\n[ \t]/gu;
const BOB_PARTSTAT =
	/ATTENDEE[^\r\n]*PARTSTAT=([A-Z-]+)[^\r\n]*bob@example\.com/u;

const ALICE_EVENT = "/dav/principals/alice/cal/primary/meeting.ics";
const BOB_CAL = "/dav/principals/bob/cal/primary/";

const invite = (uid: string, organizer = "ORGANIZER"): string =>
	[
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//test//EN",
		"BEGIN:VEVENT",
		`UID:${uid}`,
		"DTSTAMP:20300101T000000Z",
		"DTSTART:20300601T100000Z",
		"DTEND:20300601T110000Z",
		"SUMMARY:Schedule-Reply probe",
		`${organizer}:mailto:alice@example.com`,
		"ATTENDEE;PARTSTAT=ACCEPTED:mailto:alice@example.com",
		"ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:bob@example.com",
		"END:VEVENT",
		"END:VCALENDAR",
		"",
	].join("\r\n");

const firstIcsPath = (body: string): string => {
	const href = ICS_HREF.exec(body)?.[1] ?? `${BOB_CAL}missing.ics`;
	return href.startsWith("http") ? new URL(href).pathname : href;
};

/** bob deletes his copy of alice's invitation, then alice reads her own copy back */
const bobDeletes = (
	uid: string,
	headers: Record<string, string>,
	organizer?: string,
) =>
	runScript(
		[
			put(ALICE_EVENT, invite(uid, organizer), "text/calendar", {
				as: "alice",
			}),
			propfind(BOB_CAL, "", {
				as: "bob",
				headers: { Depth: "1" },
				expect: { status: 207, bodyContains: [".ics"] },
			}),
			(prev: ReadonlyArray<ScriptStepResult>) =>
				del(firstIcsPath(prev[1]?.body ?? ""), { as: "bob", headers }),
			get(ALICE_EVENT, { as: "alice" }),
		],
		twoUsers(),
	);

const bobPartstat = (results: ReadonlyArray<ScriptStepResult>) =>
	BOB_PARTSTAT.exec((results[3]?.body ?? "").replace(UNFOLD, ""))?.[1];

describe("Schedule-Reply on an attendee's DELETE (RFC 6638 §8.1)", () => {
	it("declines to the organizer when the header is absent", async () => {
		const results = await bobDeletes("schedule-reply-absent@example.com", {});
		expect(stepFailures(results)).toEqual([]);
		expect(bobPartstat(results)).toBe("DECLINED");
	});

	it("sends no reply for Schedule-Reply: F", async () => {
		const results = await bobDeletes("schedule-reply-f@example.com", {
			"Schedule-Reply": "F",
		});
		expect(stepFailures(results)).toEqual([]);
		expect(bobPartstat(results)).toBe("NEEDS-ACTION");
	});

	it("sends no reply when the ORGANIZER has SCHEDULE-AGENT=CLIENT (RFC 6638 §3.2.2.4)", async () => {
		const results = await bobDeletes(
			"schedule-reply-client@example.com",
			{},
			"ORGANIZER;SCHEDULE-AGENT=CLIENT",
		);
		expect(stepFailures(results)).toEqual([]);
		expect(bobPartstat(results)).toBe("NEEDS-ACTION");
	});
});
