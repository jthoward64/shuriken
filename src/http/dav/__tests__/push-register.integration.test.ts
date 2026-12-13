// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
	del,
	post,
	put,
	singleUser,
} from "#src/testing/script-runner/fixtures.ts";
import { runScript, stepFailures } from "#src/testing/script-runner/runner.ts";
import type {
	ScriptStepOrFactory,
	ScriptStepResult,
} from "#src/testing/script-runner/types.ts";

// ---------------------------------------------------------------------------
// Subscription management (draft sections 3.1 to 3.3)
// ---------------------------------------------------------------------------

const LOCATION_RE =
	/^https?:\/\/[^/]+\/dav\/push-subscriptions\/[0-9a-f-]{36}$/u;
const IMF_FIXDATE_RE = /GMT$/u;

const CALENDAR = "/dav/principals/test/cal/primary/";
const CAL_HOME = "/dav/principals/test/cal/";

/** A valid p256dh: the user agent key from RFC 8291 section 5 */
const P256DH =
	"BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const AUTH_SECRET = "BTBZMqHH6r4Tts7J_aSIgg";

const EVENT = [
	"BEGIN:VCALENDAR",
	"VERSION:2.0",
	"PRODID:-//test//EN",
	"BEGIN:VEVENT",
	"UID:suppressed@test",
	"DTSTAMP:20260101T000000Z",
	"DTSTART:20260601T120000Z",
	"DTEND:20260601T130000Z",
	"SUMMARY:Suppressed",
	"END:VEVENT",
	"END:VCALENDAR",
].join("\r\n");

const registerBody = (
	endpoint: string,
	trigger = "<content-update><D:depth>1</D:depth></content-update>",
): string => `<?xml version="1.0" encoding="utf-8" ?>
<push-register xmlns="https://bitfire.at/webdav-push" xmlns:D="DAV:">
  <subscription>
    <web-push-subscription>
      <push-resource>${endpoint}</push-resource>
      <content-encoding>aes128gcm</content-encoding>
      <subscription-public-key type="p256dh">${P256DH}</subscription-public-key>
      <auth-secret>${AUTH_SECRET}</auth-secret>
    </web-push-subscription>
  </subscription>
  <trigger>${trigger}</trigger>
</push-register>`;

const pushRegister = (
	path: string,
	body: string,
	expected: { readonly status: number; readonly bodyContains?: string },
) =>
	post(path, body, {
		name: `push-register ${path} → ${expected.status}`,
		as: "test",
		headers: { "Content-Type": 'application/xml; charset="utf-8"' },
		expect: expected,
	});

const locationOf = (
	prev: ReadonlyArray<ScriptStepResult>,
	index: number,
): string => prev[index]?.headers.location ?? "";

describe("WebDAV-Push registration", () => {
	it("registers a subscription and reports the granted expiry", async () => {
		const results = await runScript(
			[
				pushRegister(CALENDAR, registerBody("https://up.example.net/a"), {
					status: 204,
				}),
			],
			singleUser(),
		);
		expect(stepFailures(results)).toEqual([]);
		const headers = results[0]?.headers ?? {};
		// Section 3.1.3: an absolute registration URL, and the server's own
		// expiry in IMF-fixdate
		expect(headers.location).toMatch(LOCATION_RE);
		expect(headers.expires).toMatch(IMF_FIXDATE_RE);
	});

	it("updates the existing registration when the same push resource returns", async () => {
		// Section 3.2: the push resource is the subscription's identity, so a
		// re-registration must not create a second one
		const steps: ReadonlyArray<ScriptStepOrFactory> = [
			pushRegister(CALENDAR, registerBody("https://up.example.net/same"), {
				status: 204,
			}),
			pushRegister(CALENDAR, registerBody("https://up.example.net/same"), {
				status: 204,
			}),
		];
		const results = await runScript(steps, singleUser());
		expect(stepFailures(results)).toEqual([]);
		expect(locationOf(results, 1)).toBe(locationOf(results, 0));
	});

	it("gives each distinct push resource its own registration", async () => {
		const results = await runScript(
			[
				pushRegister(CALENDAR, registerBody("https://up.example.net/one"), {
					status: 204,
				}),
				pushRegister(CALENDAR, registerBody("https://up.example.net/two"), {
					status: 204,
				}),
			],
			singleUser(),
		);
		expect(stepFailures(results)).toEqual([]);
		expect(locationOf(results, 1)).not.toBe(locationOf(results, 0));
	});

	it("unsubscribes on DELETE and is gone afterwards", async () => {
		const steps: ReadonlyArray<ScriptStepOrFactory> = [
			pushRegister(CALENDAR, registerBody("https://up.example.net/bye"), {
				status: 204,
			}),
			(prev) =>
				del(new URL(locationOf(prev, 0)).pathname, {
					name: "DELETE registration → 204",
					as: "test",
					expect: { status: 204 },
				}),
			(prev) =>
				del(new URL(locationOf(prev, 0)).pathname, {
					name: "DELETE registration again → 404",
					as: "test",
					expect: { status: 404 },
				}),
		];
		expect(stepFailures(await runScript(steps, singleUser()))).toEqual([]);
	});

	it("registers against a collection home", async () => {
		expect(
			stepFailures(
				await runScript(
					[
						pushRegister(
							CAL_HOME,
							registerBody("https://up.example.net/home"),
							{
								status: 204,
							},
						),
					],
					singleUser(),
				),
			),
		).toEqual([]);
	});

	it("rejects a property-update-only registration on a home", async () => {
		// Draft section 3.1.3 example 3: every requested trigger is unsupported
		expect(
			stepFailures(
				await runScript(
					[
						pushRegister(
							CAL_HOME,
							registerBody(
								"https://up.example.net/x",
								"<property-update><D:depth>0</D:depth></property-update>",
							),
							{ status: 403, bodyContains: "no-supported-trigger" },
						),
					],
					singleUser(),
				),
			),
		).toEqual([]);
	});

	it("rejects a push resource that is not https", async () => {
		expect(
			stepFailures(
				await runScript(
					[
						pushRegister(CALENDAR, registerBody("http://up.example.net/a"), {
							status: 403,
							bodyContains: "invalid-subscription",
						}),
					],
					singleUser(),
				),
			),
		).toEqual([]);
	});

	it("accepts the header without disturbing the request", async () => {
		// That the header actually suppresses the notification is asserted in
		// src/services/push/triggers.integration.test.ts, which can read the
		// outbox; here the point is that carrying it changes nothing else
		const steps: ReadonlyArray<ScriptStepOrFactory> = [
			pushRegister(CALENDAR, registerBody("https://up.example.net/self"), {
				status: 204,
			}),
			(prev) =>
				put(
					`${CALENDAR}suppressed.ics`,
					EVENT,
					"text/calendar; charset=utf-8",
					{
						name: "PUT with Push-Dont-Notify",
						as: "test",
						headers: {
							"Push-Dont-Notify": `"${locationOf(prev, 0)}"`,
						},
						expect: { status: 201 },
					},
				),
		];
		expect(stepFailures(await runScript(steps, singleUser()))).toEqual([]);
	});

	it("still serves an outbox free-busy POST", async () => {
		// The two POST bodies share a verb; only the media type tells them apart
		expect(
			stepFailures(
				await runScript(
					[
						post(
							"/dav/principals/test/outbox/outbox/",
							[
								"BEGIN:VCALENDAR",
								"VERSION:2.0",
								"PRODID:-//test//EN",
								"METHOD:REQUEST",
								"BEGIN:VFREEBUSY",
								"UID:fb@test",
								"DTSTAMP:20260101T000000Z",
								"DTSTART:20260601T000000Z",
								"DTEND:20260602T000000Z",
								"ORGANIZER:mailto:test@example.com",
								"ATTENDEE:mailto:test@example.com",
								"END:VFREEBUSY",
								"END:VCALENDAR",
							].join("\r\n"),
							{ as: "test", expect: { status: 200 } },
						),
					],
					singleUser(),
				),
			),
		).toEqual([]);
	});
});
