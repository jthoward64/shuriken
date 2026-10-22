// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { isNull } from "drizzle-orm";
import { Effect, type Layer, ManagedRuntime, Option, Schema } from "effect";
import { decodeICalendar } from "#src/data/icalendar/codec.ts";
import { davScheduleMessage } from "#src/db/drizzle/schema/index.ts";
import { runDbQuery } from "#src/db/query.ts";
import {
	CollectionId,
	EntityId,
	InstanceId,
	PrincipalId,
} from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email } from "#src/domain/types/strings.ts";
import { parseVeventToForm } from "#src/services/cal-edit/parse-vevent.ts";
import { CalEditService } from "#src/services/cal-edit/service.ts";
import { InstanceRepository } from "#src/services/instance/repository.ts";
import { MailMessageSchema } from "#src/services/mailer/service.ts";
import { ProvisioningService } from "#src/services/provisioning/index.ts";
import { makeScriptRunnerLayer } from "#src/testing/script-runner/layer.ts";
import { SchedulingService } from "./service.ts";

const UID = "outbox-flow@example.com";
const decodeMailMessage = Schema.decodeUnknownSync(MailMessageSchema);

const calendar = (lines: ReadonlyArray<string>): string =>
	[
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//test//EN",
		"BEGIN:VEVENT",
		`UID:${UID}`,
		"DTSTAMP:20300101T000000Z",
		"DTSTART:20300603T100000",
		"DTEND:20300603T110000",
		"SUMMARY:Planning",
		...lines,
		"END:VEVENT",
		"END:VCALENDAR",
		"",
	].join("\r\n");

// Alice organizing, with these attendees
const organized = (...attendees: ReadonlyArray<string>) =>
	calendar([
		"ORGANIZER:mailto:alice@example.com",
		...attendees.map((a) => `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${a}`),
	]);

// Alice answering dave's invitation
const invitedBy = (partstat: string) =>
	calendar([
		"ORGANIZER:mailto:dave@external.test",
		`ATTENDEE;PARTSTAT=${partstat};RSVP=TRUE:mailto:alice@example.com`,
	]);

// Alice, her calendar, and an object stored there from `ics`
const setup = Effect.fn("test.setup")(function* (ics: string) {
	const prov = yield* ProvisioningService;
	const alice = yield* prov
		.provisionUser({
			email: Email("alice@example.com"),
			name: "Alice",
			slug: Slug("alice"),
		})
		.pipe(Effect.orDie);
	const calendarId = CollectionId(alice.calendar.id);
	const doc = yield* decodeICalendar(ics).pipe(Effect.orDie);
	const vevent = doc.root.components[0];
	if (vevent === undefined) {
		return yield* Effect.die("fixture has no VEVENT");
	}
	const calEdit = yield* CalEditService;
	yield* calEdit
		.create(calendarId, parseVeventToForm(vevent), UID)
		.pipe(Effect.orDie);
	const instances = yield* Effect.flatMap(InstanceRepository, (r) =>
		r.listByCollection(calendarId),
	);
	const instance = instances[0];
	if (instance === undefined) {
		return yield* Effect.die("object was not created");
	}
	return {
		aliceId: PrincipalId(alice.user.principal.id),
		calendarId,
		entityId: EntityId(instance.entityId),
		instanceId: InstanceId(instance.id),
	};
});

type Setup = Effect.Success<ReturnType<typeof setup>>;

// What a DAV PUT of `ics` hands scheduling, replacing `previous`
const put = Effect.fn("test.put")(function* (
	ctx: Setup,
	ics: string,
	previous?: string,
) {
	const scheduling = yield* SchedulingService;
	const doc = yield* decodeICalendar(ics).pipe(Effect.orDie);
	const previousDoc =
		previous === undefined
			? Option.none()
			: Option.some(yield* decodeICalendar(previous).pipe(Effect.orDie));
	yield* scheduling.processAfterPut({
		actingPrincipalId: ctx.aliceId,
		entityId: ctx.entityId,
		instanceId: ctx.instanceId,
		collectionId: ctx.calendarId,
		doc,
		previousDoc,
		previousScheduleTag: Option.none(),
		suppressReply: false,
	});
});

// What a DAV DELETE of the object stored from `ics` hands scheduling
const remove = Effect.fn("test.remove")(function* (ctx: Setup, ics: string) {
	const scheduling = yield* SchedulingService;
	const doc = yield* decodeICalendar(ics).pipe(Effect.orDie);
	yield* scheduling.processAfterDelete({
		actingPrincipalId: ctx.aliceId,
		entityId: ctx.entityId,
		collectionId: ctx.calendarId,
		doc,
		suppressReply: false,
	});
});

// Messages still pending, oldest first
const pending = Effect.fn("test.pending")(function* () {
	const rows = yield* runDbQuery((db) =>
		db
			.select()
			.from(davScheduleMessage)
			.where(isNull(davScheduleMessage.deletedAt))
			.orderBy(davScheduleMessage.id),
	);
	return rows.map((r) => ({
		method: r.method,
		recipient: r.recipient,
		payload: decodeMailMessage(r.payload),
	}));
});

// The services the script-runner layer provides
type Services = Layer.Success<ReturnType<typeof makeScriptRunnerLayer>>;

const run = async <A>(
	effect: (ctx: Setup) => Effect.Effect<A, unknown, Services>,
	ics: string,
): Promise<A> => {
	const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
	try {
		return await runtime.runPromise(
			Effect.flatMap(setup(ics), (ctx) => effect(ctx)),
		);
	} finally {
		await runtime.dispose();
	}
};

describe("scheduling over iMIP (integration)", () => {
	it("queues a rendered REQUEST for an off-server attendee", async () => {
		const queued = await run(
			(ctx) =>
				Effect.gen(function* () {
					yield* put(ctx, organized("carol@external.test"));
					return yield* pending();
				}),
			organized("carol@external.test"),
		);
		expect(queued.length).toBe(1);
		const [message] = queued;
		expect(message?.method).toBe("REQUEST");
		expect(message?.recipient).toBe("mailto:carol@external.test");
		expect(message?.payload.to).toEqual(["carol@external.test"]);
		expect(message?.payload.contentType).toBe(
			"text/calendar; method=REQUEST; charset=utf-8",
		);
		expect(message?.payload.text).toContain("METHOD:REQUEST\r\n");
		expect(message?.payload.text).toContain(`UID:${UID}\r\n`);
		// No calendar zone, so the floating start is anchored to UTC
		expect(message?.payload.text).toContain("DTSTART:20300603T100000Z\r\n");
	});

	it("CANCELs a removed attendee in place of their pending REQUEST", async () => {
		const queued = await run(
			(ctx) =>
				Effect.gen(function* () {
					yield* put(ctx, organized("carol@external.test"));
					yield* put(ctx, organized(), organized("carol@external.test"));
					return yield* pending();
				}),
			organized("carol@external.test"),
		);
		expect(queued.map((m) => [m.method, m.recipient])).toEqual([
			["CANCEL", "mailto:carol@external.test"],
		]);
		expect(queued[0]?.payload.text).toContain("METHOD:CANCEL\r\n");
	});

	it("CANCELs a deleted event for its off-server attendees", async () => {
		const queued = await run(
			(ctx) =>
				Effect.gen(function* () {
					yield* put(ctx, organized("carol@external.test"));
					yield* remove(ctx, organized("carol@external.test"));
					return yield* pending();
				}),
			organized("carol@external.test"),
		);
		expect(queued.map((m) => m.method)).toEqual(["CANCEL"]);
	});

	it("REPLYs to an off-server organizer", async () => {
		const queued = await run(
			(ctx) =>
				Effect.gen(function* () {
					yield* put(ctx, invitedBy("ACCEPTED"), invitedBy("NEEDS-ACTION"));
					return yield* pending();
				}),
			invitedBy("NEEDS-ACTION"),
		);
		expect(queued.map((m) => [m.method, m.recipient])).toEqual([
			["REPLY", "mailto:dave@external.test"],
		]);
		expect(queued[0]?.payload.text).toContain("METHOD:REPLY\r\n");
		expect(queued[0]?.payload.text).toContain("PARTSTAT=ACCEPTED");
	});
});
