// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { isNull } from "drizzle-orm";
import { Effect, Layer, ManagedRuntime, Option, Schema } from "effect";
import { decodeICalendar } from "#src/data/icalendar/codec.ts";
import { davScheduleMessage } from "#src/db/drizzle/schema/index.ts";
import { runDbQuery } from "#src/db/query.ts";
import { InternalError } from "#src/domain/errors.ts";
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
import { ComponentRepository } from "#src/services/component/index.ts";
import { InstanceRepository } from "#src/services/instance/repository.ts";
import {
	MailerService,
	type MailerServiceShape,
	MailMessageSchema,
} from "#src/services/mailer/service.ts";
import { ProvisioningService } from "#src/services/provisioning/index.ts";
import { makeScriptRunnerLayer } from "#src/testing/script-runner/layer.ts";
import { SchedulingDomainLayer } from "./index.ts";
import { ImipOutboxWorkerLayer } from "./outbox-worker.live.ts";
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
	const aliceId = PrincipalId(alice.user.principal.id);
	const doc = yield* decodeICalendar(ics).pipe(Effect.orDie);
	const vevent = doc.root.components[0];
	if (vevent === undefined) {
		return yield* Effect.die("fixture has no VEVENT");
	}
	const calEdit = yield* CalEditService;
	yield* calEdit
		.create(aliceId, calendarId, parseVeventToForm(vevent), UID)
		.pipe(Effect.orDie);
	const instances = yield* Effect.flatMap(InstanceRepository, (r) =>
		r.listByCollection(calendarId),
	);
	const instance = instances[0];
	if (instance === undefined) {
		return yield* Effect.die("object was not created");
	}
	return {
		aliceId,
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

// Scheduling over a stand-in mailer, replacing the test layer's own (whose mail is disabled)
// Scheduling over `mailer`, provided innermost so it replaces the runtime's own; fresh, since the runtime has already built and memoized that layer
const overMailer =
	(mailer: MailerServiceShape | undefined) =>
	<A, E, R>(effect: Effect.Effect<A, E, R>) =>
		mailer === undefined
			? effect
			: Effect.provide(
					effect,
					Layer.fresh(SchedulingDomainLayer).pipe(
						Layer.provide(Layer.succeed(MailerService, mailer)),
					),
				);

const run = async <A>(
	effect: (ctx: Setup) => Effect.Effect<A, unknown, Services>,
	ics: string,
	mailer?: MailerServiceShape,
): Promise<A> => {
	const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
	try {
		return await runtime.runPromise(
			Effect.flatMap(setup(ics), (ctx) => effect(ctx)).pipe(overMailer(mailer)),
		);
	} finally {
		await runtime.dispose();
	}
};

describe("scheduling over iMIP (integration)", () => {
	it("queues a REQUEST for an event created through the web UI", async () => {
		const queued = await run(() => pending(), organized("carol@external.test"));
		expect(queued.map((m) => m.method)).toEqual(["REQUEST"]);
		expect(queued[0]?.recipient).toBe("mailto:carol@external.test");
	});

	it("queues a CANCEL when the web UI deletes the event", async () => {
		const queued = await run(
			(ctx) =>
				Effect.gen(function* () {
					const calEdit = yield* CalEditService;
					yield* calEdit.delete(ctx.aliceId, ctx.instanceId);
					return yield* pending();
				}),
			organized("carol@external.test"),
		);
		expect(queued.map((m) => m.method)).toEqual(["CANCEL"]);
	});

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

// A mailer whose server accepts every recipient
const accepting: MailerServiceShape = {
	sendForUser: (_userId, _email, _name, message) =>
		Effect.succeed({
			accepted: [...message.to],
			rejected: [],
			messageId: null,
		}),
};

// A mailer whose server asks to try again later (RFC 5321 4xx)
const deferring: MailerServiceShape = {
	sendForUser: () =>
		Effect.fail(
			new InternalError({
				cause: Object.assign(new Error("451 try again later"), {
					responseCode: 451,
				}),
			}),
		),
};

// The SCHEDULE-STATUS on the stored copy's property for `address`
const storedStatus = Effect.fn("test.storedStatus")(function* (
	ctx: Setup,
	property: "ATTENDEE" | "ORGANIZER",
	address: string,
) {
	const tree = yield* Effect.flatMap(ComponentRepository, (r) =>
		r.loadTree(ctx.entityId, "icalendar"),
	);
	return Option.getOrThrow(tree)
		.components.flatMap((c) => c.properties)
		.find(
			(p) =>
				p.name === property &&
				p.value.type === "CAL_ADDRESS" &&
				p.value.value === `mailto:${address}`,
		)
		?.parameters.find((pa) => pa.name === "SCHEDULE-STATUS")?.value;
});

const tags = Effect.fn("test.tags")(function* (ctx: Setup) {
	const instance = yield* Effect.flatMap(InstanceRepository, (r) =>
		r.findById(ctx.instanceId),
	);
	const row = Option.getOrThrow(instance);
	return { etag: row.etag, scheduleTag: row.scheduleTag };
});

// Statuses of the messages not superseded
const statuses = Effect.fn("test.statuses")(function* () {
	const rows = yield* runDbQuery((db) =>
		db
			.select()
			.from(davScheduleMessage)
			.where(isNull(davScheduleMessage.deletedAt)),
	);
	return rows.map((r) => r.status);
});

// Queue carol's REQUEST, then send it
const inviteAndDrain = Effect.fn("test.inviteAndDrain")(function* (ctx: Setup) {
	yield* put(ctx, organized("carol@external.test"));
	const before = yield* tags(ctx);
	const pendingStatus = yield* storedStatus(
		ctx,
		"ATTENDEE",
		"carol@external.test",
	);
	const claimed = yield* Effect.flatMap(SchedulingService, (s) =>
		s.drainOutbox(),
	);
	return {
		before,
		after: yield* tags(ctx),
		pendingStatus,
		claimed,
		status: yield* storedStatus(ctx, "ATTENDEE", "carol@external.test"),
		rows: yield* statuses(),
	};
});

describe("iMIP outbox delivery (integration)", () => {
	it("fails a message with 5.2 while mail is disabled, changing the ETag but not the Schedule-Tag", async () => {
		const r = await run(
			(ctx) => inviteAndDrain(ctx),
			organized("carol@external.test"),
		);
		expect(r.pendingStatus).toBe("1.0");
		expect(r.claimed).toBe(1);
		expect(r.rows).toEqual(["failed"]);
		expect(r.status).toBe("5.2");
		expect(r.after.etag).not.toBe(r.before.etag);
		expect(r.after.scheduleTag).toBe(r.before.scheduleTag);
	});

	it("records 1.1 once the recipient's server accepts it", async () => {
		const r = await run(
			(ctx) => inviteAndDrain(ctx),
			organized("carol@external.test"),
			accepting,
		);
		expect(r.rows).toEqual(["delivered"]);
		expect(r.status).toBe("1.1");
	});

	it("keeps a transiently failed message pending for a retry, leaving 1.0", async () => {
		const r = await run(
			(ctx) =>
				Effect.gen(function* () {
					const result = yield* inviteAndDrain(ctx);
					const again = yield* Effect.flatMap(SchedulingService, (s) =>
						s.drainOutbox(),
					);
					return { ...result, again };
				}),
			organized("carol@external.test"),
			deferring,
		);
		expect(r.rows).toEqual(["pending"]);
		expect(r.status).toBe("1.0");
		// Not due again until its retry delay has passed
		expect(r.again).toBe(0);
	});

	it("records a REPLY's delivery on the ORGANIZER of the attendee's copy", async () => {
		const status = await run(
			(ctx) =>
				Effect.gen(function* () {
					yield* put(ctx, invitedBy("ACCEPTED"), invitedBy("NEEDS-ACTION"));
					yield* Effect.flatMap(SchedulingService, (s) => s.drainOutbox());
					return yield* storedStatus(ctx, "ORGANIZER", "dave@external.test");
				}),
			invitedBy("NEEDS-ACTION"),
			accepting,
		);
		expect(status).toBe("1.1");
	});
});

/** Within this, only the NOTIFY path can have drained: the sweep runs a minute apart */
const NOTIFY_DEADLINE_MS = 5000;
const POLL_MS = 50;
const LISTEN_SETTLE_MS = 500;

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

describe("iMIP outbox worker (integration)", () => {
	it("sends a message as soon as it is queued", async () => {
		// One layer value, used twice, so the worker fibers share the test's database
		const app = makeScriptRunnerLayer();
		const runtime = ManagedRuntime.make(
			Layer.mergeAll(app, ImipOutboxWorkerLayer.pipe(Layer.provide(app))),
		);
		try {
			// Build the runtime first: a NOTIFY sent before the worker's LISTEN is lost (the sweep would pick it up a minute later)
			await runtime.runPromise(Effect.void);
			await sleep(LISTEN_SETTLE_MS);
			await runtime.runPromise(
				Effect.flatMap(setup(organized("carol@external.test")), (ctx) =>
					put(ctx, organized("carol@external.test")),
				),
			);
			const deadline = Date.now() + NOTIFY_DEADLINE_MS;
			let rows = await runtime.runPromise(statuses());
			while (rows.includes("pending") && Date.now() < deadline) {
				await sleep(POLL_MS);
				rows = await runtime.runPromise(statuses());
			}
			// Mail is disabled in tests, so the attempt fails rather than sends
			expect(rows).toEqual(["failed"]);
		} finally {
			await runtime.dispose();
		}
	});
});
