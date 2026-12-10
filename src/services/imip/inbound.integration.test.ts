// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, ManagedRuntime, Option, Redacted } from "effect";
import { decodeICalendar } from "#src/data/icalendar/codec.ts";
import type { IrComponent } from "#src/data/ir.ts";
import {
	type CollectionId,
	EntityId,
	type PrincipalId,
	UserId,
} from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email } from "#src/domain/types/strings.ts";
import { parseVeventToForm } from "#src/services/cal-edit/parse-vevent.ts";
import { CalEditService } from "#src/services/cal-edit/service.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { InstanceRepository } from "#src/services/instance/repository.ts";
import { ProvisioningService } from "#src/services/provisioning/index.ts";
import { UserService } from "#src/services/user/index.ts";
import { testAppConfig } from "#src/testing/config.ts";
import { makeScriptRunnerLayer } from "#src/testing/script-runner/layer.ts";
import { ImipInboundService } from "./inbound.ts";

// ---------------------------------------------------------------------------
// End-to-end inbound iMIP:
//   * REQUEST for a brand-new UID lands in the recipient's default calendar
//   * REQUEST for the same UID updates the existing event
//   * CANCEL marks it cancelled (RFC 6638 §4.1)
//   * UnknownRecipient outcome when no user matches the To address
// ---------------------------------------------------------------------------

const REQUEST_BODY = (
	uid: string,
	summary: string,
	organizer = "organizer@remote.example",
	extra: ReadonlyArray<string> = [],
) =>
	[
		`From: ${organizer}`,
		"To: alice@example.com",
		"Subject: Invitation",
		"Content-Type: text/calendar; method=REQUEST; charset=utf-8",
		"",
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//remote//EN",
		"METHOD:REQUEST",
		"BEGIN:VEVENT",
		`UID:${uid}`,
		"DTSTAMP:20260501T000000Z",
		`SUMMARY:${summary}`,
		"DTSTART:20260601T120000Z",
		"DTEND:20260601T130000Z",
		`ORGANIZER:mailto:${organizer}`,
		"ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:alice@example.com",
		"END:VEVENT",
		...extra,
		"END:VCALENDAR",
	].join("\r\n");

const CANCEL_BODY = (uid: string) =>
	[
		"From: organizer@remote.example",
		"To: alice@example.com",
		"Subject: Cancelled",
		"Content-Type: text/calendar; method=CANCEL; charset=utf-8",
		"",
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//remote//EN",
		"METHOD:CANCEL",
		"BEGIN:VEVENT",
		`UID:${uid}`,
		"DTSTAMP:20260502T000000Z",
		"SEQUENCE:1",
		"SUMMARY:Cancelled meeting",
		"DTSTART:20260601T120000Z",
		"ORGANIZER:mailto:organizer@remote.example",
		"ATTENDEE:mailto:alice@example.com",
		"END:VEVENT",
		"END:VCALENDAR",
	].join("\r\n");

// Alice, with a local password, and her primary calendar
const provisionAlice = Effect.fn("test.provisionAlice")(function* () {
	const prov = yield* ProvisioningService;
	const userSvc = yield* UserService;
	const a = yield* prov
		.provisionUser({
			email: Email("alice@example.com"),
			name: "Alice",
			slug: Slug("alice"),
		})
		.pipe(Effect.orDie);
	yield* userSvc
		.addCredential(UserId(a.user.user.id), {
			source: "local",
			authId: "alice@example.com",
			password: Redacted.make("alice"),
		})
		.pipe(Effect.orDie);
	return {
		aliceId: a.user.principal.id as PrincipalId,
		aliceCal: a.calendar.id as CollectionId,
	};
});

// One inbound delivery and its outcome
const deliver = Effect.fn("test.deliver")(function* (body: string, to: string) {
	const inbound = yield* ImipInboundService;
	return yield* inbound.process({
		recipientEmail: to,
		rawMessage: new TextEncoder().encode(body),
	});
});

// The one object stored in a calendar, as its VCALENDAR tree
const onlyObject = Effect.fn("test.onlyObject")(function* (
	calendarId: CollectionId,
) {
	const rows = yield* Effect.flatMap(InstanceRepository, (r) =>
		r.listByCollection(calendarId),
	);
	const row = rows[0];
	if (rows.length !== 1 || row === undefined) {
		return yield* Effect.die(`expected one object, found ${rows.length}`);
	}
	const tree = yield* Effect.flatMap(ComponentRepository, (cr) =>
		cr.loadTree(EntityId(row.entityId), "icalendar"),
	);
	return Option.getOrThrow(tree);
});

describe("ImipInboundService (integration)", () => {
	it("REQUEST → updates existing → CANCEL → unknown recipient", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const { aliceCal } = await runtime.runPromise(provisionAlice());
			const inbound = (body: string, to: string) =>
				runtime.runPromise(deliver(body, to));

			const uid = "remote-evt-1@example.com";
			const r1 = await inbound(REQUEST_BODY(uid, "Lunch"), "alice@example.com");
			expect(r1._tag).toBe("Applied");

			// Should now exist in Alice's calendar.
			const after1 = await runtime.runPromise(
				Effect.flatMap(InstanceRepository, (r) => r.listByCollection(aliceCal)),
			);
			expect(after1.length).toBe(1);

			// Same UID, updated SUMMARY → applies as update (still 1 instance).
			const r2 = await inbound(
				REQUEST_BODY(uid, "Long lunch"),
				"alice@example.com",
			);
			expect(r2._tag).toBe("Applied");
			const after2 = await runtime.runPromise(
				Effect.flatMap(InstanceRepository, (r) => r.listByCollection(aliceCal)),
			);
			expect(after2.length).toBe(1);

			// CANCEL marks Alice's copy cancelled rather than deleting it
			const r3 = await inbound(CANCEL_BODY(uid), "alice@example.com");
			expect(r3._tag).toBe("Applied");
			const after3 = await runtime.runPromise(
				Effect.flatMap(InstanceRepository, (r) => r.listByCollection(aliceCal)),
			);
			expect(after3.length).toBe(1);
			const cancelled = await runtime.runPromise(onlyObject(aliceCal));
			const vevent = cancelled.components.find((c) => c.name === "VEVENT");
			expect(
				vevent?.properties.find((p) => p.name === "STATUS")?.value,
			).toMatchObject({ value: "CANCELLED" });

			// Unknown recipient.
			const r4 = await inbound(REQUEST_BODY("x", "x"), "bob@example.com");
			expect(r4._tag).toBe("UnknownRecipient");
		} finally {
			await runtime.dispose();
		}
	});

	it("refuses a REQUEST for an event someone else organizes", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const { aliceCal } = await runtime.runPromise(provisionAlice());
			const uid = "remote-evt-2@example.com";
			await runtime.runPromise(
				deliver(REQUEST_BODY(uid, "Lunch"), "alice@example.com"),
			);
			const forged = await runtime.runPromise(
				deliver(
					REQUEST_BODY(uid, "Moved to my place", "mallory@evil.example"),
					"alice@example.com",
				),
			);
			expect(forged._tag).toBe("SenderNotAuthorized");
			const stored = await runtime.runPromise(onlyObject(aliceCal));
			const summary = stored.components
				.find((c) => c.name === "VEVENT")
				?.properties.find((p) => p.name === "SUMMARY")?.value;
			expect(summary).toMatchObject({ value: "Lunch" });
		} finally {
			await runtime.dispose();
		}
	});

	it("decodes a body in the charset it declares, not as UTF-8", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const { aliceCal } = await runtime.runPromise(provisionAlice());
			const latin1 = REQUEST_BODY("latin1@example.com", "Caf\u00e9")
				.replace("charset=utf-8", "charset=iso-8859-1")
				.split("")
				.map((c) => c.charCodeAt(0));
			const outcome = await runtime.runPromise(
				Effect.flatMap(ImipInboundService, (inbound) =>
					inbound.process({
						recipientEmail: "alice@example.com",
						rawMessage: Uint8Array.from(latin1),
					}),
				),
			);
			expect(outcome._tag).toBe("Applied");
			const stored = await runtime.runPromise(onlyObject(aliceCal));
			const summary = stored.components
				.find((c) => c.name === "VEVENT")
				?.properties.find((p) => p.name === "SUMMARY")?.value;
			expect(summary).toMatchObject({ value: "Caf\u00e9" });
		} finally {
			await runtime.dispose();
		}
	});

	it("refuses unparseable calendar data for good", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			await runtime.runPromise(provisionAlice());
			const outcome = await runtime.runPromise(
				deliver(
					"Content-Type: text/calendar; method=REQUEST\r\n\r\nBEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:garbage\r\n",
					"alice@example.com",
				),
			);
			expect(outcome._tag).toBe("MalformedIcs");
		} finally {
			await runtime.dispose();
		}
	});

	it("keeps a series' overrides from an invitation", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const { aliceCal } = await runtime.runPromise(provisionAlice());
			const uid = "remote-series@example.com";
			const body = REQUEST_BODY(uid, "Weekly", undefined, [
				"BEGIN:VEVENT",
				`UID:${uid}`,
				"DTSTAMP:20260501T000000Z",
				"RECURRENCE-ID:20260608T120000Z",
				"SUMMARY:Weekly, moved",
				"DTSTART:20260609T120000Z",
				"DTEND:20260609T130000Z",
				"ORGANIZER:mailto:organizer@remote.example",
				"ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:alice@example.com",
				"END:VEVENT",
			]).replace(
				"DTEND:20260601T130000Z\r\n",
				"DTEND:20260601T130000Z\r\nRRULE:FREQ=WEEKLY;COUNT=4\r\n",
			);
			const outcome = await runtime.runPromise(
				deliver(body, "alice@example.com"),
			);
			expect(outcome._tag).toBe("Applied");
			const stored = await runtime.runPromise(onlyObject(aliceCal));
			const vevents = stored.components.filter((c) => c.name === "VEVENT");
			expect(vevents.length).toBe(2);
		} finally {
			await runtime.dispose();
		}
	});
});

const SERIES_UID = "team-sync@example.com";

// Alice's weekly series with carol invited, as the organizer's copy
const ORGANIZER_SERIES = [
	"BEGIN:VCALENDAR",
	"VERSION:2.0",
	"PRODID:-//test//EN",
	"BEGIN:VEVENT",
	`UID:${SERIES_UID}`,
	"DTSTAMP:20300101T000000Z",
	"DTSTART:20300603T100000",
	"DTEND:20300603T110000",
	"RRULE:FREQ=WEEKLY;COUNT=4",
	"SUMMARY:Team sync",
	"ORGANIZER:mailto:alice@example.com",
	"ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:carol@external.test",
	"END:VEVENT",
	"END:VCALENDAR",
	"",
].join("\r\n");

// An emailed REPLY from carol to alice
const REPLY_BODY = (
	lines: ReadonlyArray<string>,
	organizer = "alice",
	headers: ReadonlyArray<string> = [],
) =>
	[
		...headers,
		"From: carol@external.test",
		"To: alice@example.com",
		"Subject: Reply",
		"Content-Type: text/calendar; method=REPLY; charset=utf-8",
		"",
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//remote//EN",
		"METHOD:REPLY",
		"BEGIN:VEVENT",
		`UID:${SERIES_UID}`,
		`ORGANIZER:mailto:${organizer}@example.com`,
		...lines,
		"END:VEVENT",
		"END:VCALENDAR",
	].join("\r\n");

// Alice's organizer copy of the series, created as inbound REQUESTs are
const createOrganizerSeries = Effect.fn("test.createOrganizerSeries")(
	function* (aliceId: PrincipalId, aliceCal: CollectionId) {
		const doc = yield* decodeICalendar(ORGANIZER_SERIES).pipe(Effect.orDie);
		const vevent = doc.root.components[0];
		if (vevent === undefined) {
			return yield* Effect.die("fixture has no VEVENT");
		}
		const calEdit = yield* CalEditService;
		yield* calEdit
			.create(aliceId, aliceCal, parseVeventToForm(vevent), SERIES_UID)
			.pipe(Effect.orDie);
		const instances = yield* Effect.flatMap(InstanceRepository, (r) =>
			r.listByCollection(aliceCal),
		);
		const created = instances[0];
		if (created === undefined) {
			return yield* Effect.die("organizer copy was not created");
		}
		return EntityId(created.entityId);
	},
);

// carol's PARTSTAT on the master, or on the override whose RECURRENCE-ID starts with `date`
const carolPartstat = (root: IrComponent, date?: string): string | undefined =>
	root.components
		.find((c) => {
			const rid = c.properties.find((p) => p.name === "RECURRENCE-ID");
			return date === undefined
				? rid === undefined
				: rid?.value.type === "PLAIN_DATE_TIME" &&
						rid.value.value.toString().startsWith(date);
		})
		?.properties.find(
			(p) =>
				p.name === "ATTENDEE" &&
				p.value.type === "CAL_ADDRESS" &&
				p.value.value === "mailto:carol@external.test",
		)
		?.parameters.find((pa) => pa.name === "PARTSTAT")?.value;

describe("ImipInboundService REPLY (integration)", () => {
	it("applies replies per instance, in order, only for the organizer", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const { aliceId, aliceCal } = await runtime.runPromise(provisionAlice());
			const entityId = await runtime.runPromise(
				createOrganizerSeries(aliceId, aliceCal),
			);
			const organizerCopy = () =>
				runtime.runPromise(
					Effect.flatMap(ComponentRepository, (r) =>
						r.loadTree(entityId, "icalendar"),
					).pipe(Effect.map(Option.getOrThrow)),
				);
			const inbound = (body: string) =>
				runtime.runPromise(deliver(body, "alice@example.com"));

			const accepted = await inbound(
				REPLY_BODY([
					"DTSTAMP:20300102T100000Z",
					"ATTENDEE;PARTSTAT=ACCEPTED:mailto:carol@external.test",
				]),
			);
			expect(accepted._tag).toBe("Applied");
			expect(carolPartstat(await organizerCopy())).toBe("ACCEPTED");

			// An older reply arriving late is discarded (RFC 5546 §2.1.5 rule 4)
			await inbound(
				REPLY_BODY([
					"DTSTAMP:20300102T090000Z",
					"ATTENDEE;PARTSTAT=DECLINED:mailto:carol@external.test",
				]),
			);
			expect(carolPartstat(await organizerCopy())).toBe("ACCEPTED");

			// Declining one instance answers only that instance
			await inbound(
				REPLY_BODY([
					"DTSTAMP:20300102T110000Z",
					"RECURRENCE-ID:20300610T100000",
					"ATTENDEE;PARTSTAT=DECLINED:mailto:carol@external.test",
				]),
			);
			const afterInstance = await organizerCopy();
			expect(carolPartstat(afterInstance, "2030-06-10")).toBe("DECLINED");
			expect(carolPartstat(afterInstance)).toBe("ACCEPTED");

			// A reply addressed to alice for an event she does not organize is refused
			const misdirected = await inbound(
				REPLY_BODY(
					[
						"DTSTAMP:20300102T120000Z",
						"ATTENDEE;PARTSTAT=DECLINED:mailto:carol@external.test",
					],
					"bob",
				),
			);
			expect(misdirected._tag).toBe("SenderNotAuthorized");
			expect(carolPartstat(await organizerCopy())).toBe("ACCEPTED");
		} finally {
			await runtime.dispose();
		}
	});
});

describe("ImipInboundService sender authentication (RFC 8601)", () => {
	it("applies a message only with a trusted dmarc=pass for its originator", async () => {
		const runtime = ManagedRuntime.make(
			makeScriptRunnerLayer({
				mail: {
					...testAppConfig.mail,
					imipTrustedAuthservIds: ["mx.example.net"],
				},
			}),
		);
		try {
			const { aliceId, aliceCal } = await runtime.runPromise(provisionAlice());
			const entityId = await runtime.runPromise(
				createOrganizerSeries(aliceId, aliceCal),
			);
			const carolOnMaster = async () =>
				carolPartstat(
					await runtime.runPromise(
						Effect.flatMap(ComponentRepository, (r) =>
							r.loadTree(entityId, "icalendar"),
						).pipe(Effect.map(Option.getOrThrow)),
					),
				);
			const accept = (headers: ReadonlyArray<string>) =>
				runtime.runPromise(
					deliver(
						REPLY_BODY(
							[
								"DTSTAMP:20300102T100000Z",
								"ATTENDEE;PARTSTAT=ACCEPTED:mailto:carol@external.test",
							],
							"alice",
							headers,
						),
						"alice@example.com",
					),
				);

			expect((await accept([]))._tag).toBe("SenderNotAuthorized");
			expect(
				(
					await accept([
						"Authentication-Results: mx.attacker.test; dmarc=pass header.from=external.test",
					])
				)._tag,
			).toBe("SenderNotAuthorized");
			expect(await carolOnMaster()).toBe("NEEDS-ACTION");

			const trusted = await accept([
				"Authentication-Results: mx.example.net;",
				"\tdkim=pass header.d=external.test;",
				"\tdmarc=pass (p=reject) header.from=external.test",
			]);
			expect(trusted._tag).toBe("Applied");
			expect(await carolOnMaster()).toBe("ACCEPTED");

			// An invitation speaks for its ORGANIZER: a pass for another domain does not cover it
			const invitation = [
				"Authentication-Results: mx.example.net; dmarc=pass header.from=external.test",
				REQUEST_BODY("remote-evt@example.com", "Lunch").replace(
					"BEGIN:VEVENT\r\n",
					"BEGIN:VEVENT\r\nORGANIZER:mailto:organizer@remote.example\r\n",
				),
			].join("\r\n");
			expect(
				(await runtime.runPromise(deliver(invitation, "alice@example.com")))
					._tag,
			).toBe("SenderNotAuthorized");
		} finally {
			await runtime.dispose();
		}
	});
});
