// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, ManagedRuntime, Option, Redacted, Schema } from "effect";
import { editTargetOf, seriesOf } from "#src/data/icalendar/series.ts";
import {
	type CollectionId,
	EntityId,
	InstanceId,
	type PrincipalId,
	UserId,
} from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email } from "#src/domain/types/strings.ts";
import { handleRequest } from "#src/http/router.ts";
import { parseVeventToForm } from "#src/services/cal-edit/parse-vevent.ts";
import { CalEditService } from "#src/services/cal-edit/service.ts";
import { emptyEventForm } from "#src/services/cal-edit/types.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { InstanceRepository } from "#src/services/instance/repository.ts";
import { ProvisioningService } from "#src/services/provisioning/index.ts";
import { UserService } from "#src/services/user/index.ts";
import { makeScriptRunnerLayer } from "#src/testing/script-runner/layer.ts";
import { mockClientAddress } from "#src/testing/script-runner/runner.ts";

/** The subset of the events feed payload this test asserts on. */
const FeedEventsSchema = Schema.fromJsonString(
	Schema.Array(
		Schema.Struct({
			title: Schema.String,
			allDay: Schema.Boolean,
			start: Schema.String,
			extendedProps: Schema.Struct({
				recurring: Schema.Boolean,
				recurrenceId: Schema.NullOr(Schema.String),
			}),
		}),
	),
);

const decodeFeedEvents = Schema.decodeSync(FeedEventsSchema);

// ---------------------------------------------------------------------------
// End-to-end exercise for CalEditService + the events JSON endpoint:
//   * create a timed event, then a recurring all-day event
//   * the JSON feed exposes both with the correct shape
//   * editing the timed event preserves UID and reflects SUMMARY change
//   * deleting drops the event from the feed
// ---------------------------------------------------------------------------

const ALICE_AUTH = `Basic ${btoa("alice@example.com:alice")}`;

const JUNE = "start=2026-06-01T00:00:00Z&end=2026-07-01T00:00:00Z";

// A series as another client writes it: a TZID with its VTIMEZONE, an EXDATE and a moved occurrence
const FOREIGN_SERIES = [
	"BEGIN:VCALENDAR",
	"VERSION:2.0",
	"PRODID:-//other//client//EN",
	"BEGIN:VTIMEZONE",
	"TZID:Europe/Berlin",
	"BEGIN:STANDARD",
	"DTSTART:19701025T030000",
	"TZOFFSETFROM:+0200",
	"TZOFFSETTO:+0100",
	"RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
	"END:STANDARD",
	"BEGIN:DAYLIGHT",
	"DTSTART:19700329T020000",
	"TZOFFSETFROM:+0100",
	"TZOFFSETTO:+0200",
	"RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
	"END:DAYLIGHT",
	"END:VTIMEZONE",
	"BEGIN:VEVENT",
	"UID:standup@other",
	"DTSTAMP:20260101T000000Z",
	"DTSTART;TZID=Europe/Berlin:20260601T090000",
	"DTEND;TZID=Europe/Berlin:20260601T091500",
	"RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4",
	"EXDATE;TZID=Europe/Berlin:20260608T090000",
	"SUMMARY:Standup",
	"END:VEVENT",
	"BEGIN:VEVENT",
	"UID:standup@other",
	"DTSTAMP:20260101T000000Z",
	"RECURRENCE-ID;TZID=Europe/Berlin:20260615T090000",
	"DTSTART;TZID=Europe/Berlin:20260616T100000",
	"DTEND;TZID=Europe/Berlin:20260616T101500",
	"SUMMARY:Standup (moved)",
	"END:VEVENT",
	"END:VCALENDAR",
	"",
].join("\r\n");

describe("Calendar CRUD + events feed (integration)", () => {
	it("create → JSON feed → update → delete", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const { aliceId, calendarId } = await runtime.runPromise(
				Effect.gen(function* () {
					const prov = yield* ProvisioningService;
					const userSvc = yield* UserService;
					const alice = yield* prov
						.provisionUser({
							email: Email("alice@example.com"),
							name: "Alice",
							slug: Slug("alice"),
						})
						.pipe(Effect.orDie);
					yield* userSvc
						.addCredential(UserId(alice.user.user.id), {
							source: "local",
							authId: "alice@example.com",
							password: Redacted.make("alice"),
						})
						.pipe(Effect.orDie);
					return {
						aliceId: alice.user.principal.id as PrincipalId,
						calendarId: alice.calendar.id as CollectionId,
					};
				}),
			);

			// Create a timed event.
			const timed = await runtime.runPromise(
				Effect.flatMap(CalEditService, (s) =>
					s.create(aliceId, calendarId, {
						...emptyEventForm,
						summary: "Lunch",
						start: "2026-06-01T12:00",
						end: "2026-06-01T13:00",
					}),
				),
			);
			expect(timed.entityId).toBeTruthy();

			// Create a recurring all-day event.
			const recurring = await runtime.runPromise(
				Effect.flatMap(CalEditService, (s) =>
					s.create(aliceId, calendarId, {
						...emptyEventForm,
						summary: "Anniversary",
						allDay: true,
						start: "2026-06-15",
						end: "2026-06-16",
						recurrenceFreq: "YEARLY",
					}),
				),
			);
			expect(recurring.entityId).toBeTruthy();

			// Sanity probe: instances should exist in the DB now.
			const instances = await runtime.runPromise(
				Effect.flatMap(InstanceRepository, (r) =>
					r.listByCollection(calendarId),
				),
			);
			expect(instances.length).toBe(2);

			// Hit the JSON feed.
			const feedRes = await runtime.runPromise(
				handleRequest(
					new Request(
						`http://localhost/ui/api/calendar/${calendarId}/events?${JUNE}`,
						{
							headers: { Authorization: ALICE_AUTH },
						},
					),
					mockClientAddress,
				),
			);
			expect(feedRes.status).toBe(200);
			const feed = decodeFeedEvents(await feedRes.text());
			expect(feed.length).toBe(2);
			const lunch = feed.find((e) => e.title === "Lunch");
			const anniversary = feed.find((e) => e.title === "Anniversary");
			expect(lunch?.allDay).toBe(false);
			expect(lunch?.extendedProps.recurring).toBe(false);
			expect(anniversary?.allDay).toBe(true);
			expect(anniversary?.extendedProps.recurring).toBe(true);
			expect(anniversary?.extendedProps.recurrenceId).toBe("20260615");

			// Update the timed event.
			const updated = await runtime.runPromise(
				Effect.flatMap(CalEditService, (s) =>
					s.update(aliceId, timed.instanceId, {
						...emptyEventForm,
						summary: "Long lunch",
						start: "2026-06-01T12:00",
						end: "2026-06-01T14:00",
					}),
				),
			);
			expect(updated.uid).toBe(timed.uid);

			// Confirm IR tree reflects the new SUMMARY.
			const tree = await runtime.runPromise(
				Effect.flatMap(ComponentRepository, (cr) =>
					cr.loadTree(EntityId(timed.entityId), "icalendar"),
				),
			);
			expect(tree._tag).toBe("Some");
			if (tree._tag === "Some") {
				const vevent = tree.value.components.find((c) => c.name === "VEVENT");
				const summary = vevent?.properties.find((p) => p.name === "SUMMARY");
				expect(summary?.value).toMatchObject({
					type: "TEXT",
					value: "Long lunch",
				});
			}

			// Delete the recurring event; feed should drop to 1.
			await runtime.runPromise(
				Effect.flatMap(CalEditService, (s) =>
					s.delete(aliceId, recurring.instanceId),
				),
			);
			const feedAfter = await runtime.runPromise(
				handleRequest(
					new Request(
						`http://localhost/ui/api/calendar/${calendarId}/events?${JUNE}`,
						{
							headers: { Authorization: ALICE_AUTH },
						},
					),
					mockClientAddress,
				),
			);
			const feed2 = decodeFeedEvents(await feedAfter.text());
			expect(feed2.length).toBe(1);
		} finally {
			await runtime.dispose();
		}
	});

	it("an edit keeps another client's overrides, VTIMEZONE and TZID", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const { aliceId, calendarId } = await runtime.runPromise(
				Effect.gen(function* () {
					const prov = yield* ProvisioningService;
					const userSvc = yield* UserService;
					const alice = yield* prov
						.provisionUser({
							email: Email("alice@example.com"),
							name: "Alice",
							slug: Slug("alice"),
						})
						.pipe(Effect.orDie);
					yield* userSvc
						.addCredential(UserId(alice.user.user.id), {
							source: "local",
							authId: "alice@example.com",
							password: Redacted.make("alice"),
						})
						.pipe(Effect.orDie);
					return {
						aliceId: alice.user.principal.id as PrincipalId,
						calendarId: alice.calendar.id as CollectionId,
					};
				}),
			);
			const put = await runtime.runPromise(
				handleRequest(
					new Request(
						"http://localhost/dav/principals/alice/cal/primary/standup.ics",
						{
							method: "PUT",
							headers: {
								"Content-Type": "text/calendar; charset=utf-8",
								Authorization: ALICE_AUTH,
							},
							body: FOREIGN_SERIES,
						},
					),
					mockClientAddress,
				),
			);
			expect(put.status).toBe(201);

			const instance = await runtime.runPromise(
				InstanceRepository.pipe(
					Effect.flatMap((r) => r.listByCollection(calendarId)),
					Effect.map((rows) => rows.find((r) => r.slug === "standup.ics")),
				),
			);
			if (instance === undefined) {
				throw new Error("PUT instance missing");
			}

			// Edit through the UI path: the form as the edit page shows it, with a new title
			await runtime.runPromise(
				Effect.gen(function* () {
					const repo = yield* ComponentRepository;
					const tree = yield* repo.loadTree(
						EntityId(instance.entityId),
						"icalendar",
					);
					const master = Option.getOrThrow(
						Option.flatMap(tree, (t) => editTargetOf(t, "VEVENT")),
					);
					const calEdit = yield* CalEditService;
					const form = parseVeventToForm(master);
					yield* calEdit.update(aliceId, InstanceId(instance.id), {
						...form,
						summary: "Team standup",
					});
				}),
			);

			const after = await runtime.runPromise(
				Effect.flatMap(ComponentRepository, (cr) =>
					cr.loadTree(EntityId(instance.entityId), "icalendar"),
				),
			);
			const root = Option.getOrThrow(after);
			expect(root.components.map((c) => c.name).sort()).toEqual([
				"VEVENT",
				"VEVENT",
				"VTIMEZONE",
			]);
			const master = Option.getOrThrow(seriesOf(root, "VEVENT").master);
			const dtstart = master.properties.find((p) => p.name === "DTSTART");
			expect(dtstart?.parameters).toEqual([
				{ name: "TZID", value: "Europe/Berlin" },
			]);

			// The feed honors the EXDATE and the moved occurrence
			const feedRes = await runtime.runPromise(
				handleRequest(
					new Request(
						`http://localhost/ui/api/calendar/${calendarId}/events?${JUNE}`,
						{ headers: { Authorization: ALICE_AUTH } },
					),
					mockClientAddress,
				),
			);
			const feed = decodeFeedEvents(await feedRes.text());
			expect(feed.map((e) => [e.title, e.start])).toEqual([
				["Team standup", "2026-06-01T09:00:00+02:00"],
				["Standup (moved)", "2026-06-16T10:00:00+02:00"],
				["Team standup", "2026-06-22T09:00:00+02:00"],
			]);
		} finally {
			await runtime.dispose();
		}
	});
});
