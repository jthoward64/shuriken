// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, type Layer, ManagedRuntime, Option } from "effect";
import { makeEtag } from "#src/data/etag.ts";
import { decodeICalendar, encodeICalendar } from "#src/data/icalendar/codec.ts";
import { CollectionId, EntityId, PrincipalId } from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email } from "#src/domain/types/strings.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { InstanceService } from "#src/services/instance/index.ts";
import { ProvisioningService } from "#src/services/provisioning/index.ts";
import { TrashService } from "#src/services/trash/service.ts";
import { makeScriptRunnerLayer } from "#src/testing/script-runner/layer.ts";
import { ObjectWriter } from "./service.ts";

const calendar = (uid: string, lines: ReadonlyArray<string>): string =>
	[
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//test//EN",
		"BEGIN:VEVENT",
		`UID:${uid}`,
		"DTSTART:20300603T100000",
		"DTEND:20300603T110000",
		"SUMMARY:Planning",
		...lines,
		"END:VEVENT",
		"END:VCALENDAR",
		"",
	].join("\r\n");

const STAMP = "DTSTAMP:20300101T000000Z";

const owner = Effect.fn("test.owner")(function* () {
	const prov = yield* ProvisioningService;
	const alice = yield* prov
		.provisionUser({
			email: Email("alice@example.com"),
			name: "Alice",
			slug: Slug("alice"),
		})
		.pipe(Effect.orDie);
	return {
		aliceId: PrincipalId(alice.user.principal.id),
		calendarId: CollectionId(alice.calendar.id),
	};
});

type Owner = Effect.Success<ReturnType<typeof owner>>;

const create = Effect.fn("test.create")(function* (
	o: Owner,
	slug: string,
	ics: string,
) {
	const writer = yield* ObjectWriter;
	return yield* writer.put({
		actingPrincipalId: o.aliceId,
		target: { kind: "create", collectionId: o.calendarId, slug: Slug(slug) },
		doc: yield* decodeICalendar(ics).pipe(Effect.orDie),
		suppressReply: false,
	});
});

// The ETag of what is stored for an entity right now
const etagOfStored = Effect.fn("test.etagOfStored")(function* (
	entityId: EntityId,
) {
	const componentRepo = yield* ComponentRepository;
	const root = yield* componentRepo.loadTree(entityId, "icalendar");
	if (Option.isNone(root)) {
		return yield* Effect.die("nothing stored");
	}
	return yield* makeEtag(
		yield* encodeICalendar({ kind: "icalendar", root: root.value }),
	);
});

type Services = Layer.Success<ReturnType<typeof makeScriptRunnerLayer>>;

const run = async <A, E>(
	effect: (o: Owner) => Effect.Effect<A, E, Services>,
): Promise<A> => {
	const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
	try {
		return await runtime.runPromise(Effect.flatMap(owner(), effect));
	} finally {
		await runtime.dispose();
	}
};

describe("ObjectWriter (integration)", () => {
	it("reports the stored ETag when it stores what was sent", async () => {
		const out = await run((o) =>
			Effect.gen(function* () {
				const result = yield* create(o, "a.ics", calendar("a@x", [STAMP]));
				const stored = yield* (yield* InstanceService).findById(
					result.instanceId,
				);
				return { result, storedEtag: stored.etag };
			}),
		);
		expect(out.result.created).toBe(true);
		expect(Option.getOrNull(out.result.etag)).toBe(out.storedEtag);
	});

	it("reports no ETag when it fills in a missing DTSTAMP (RFC 4791 §5.3.4)", async () => {
		const result = await run((o) => create(o, "b.ics", calendar("b@x", [])));
		expect(Option.isNone(result.etag)).toBe(true);
	});

	it("keeps the stored ETag in step with the content scheduling writes back", async () => {
		const out = await run((o) =>
			Effect.gen(function* () {
				const result = yield* create(
					o,
					"c.ics",
					calendar("c@x", [
						STAMP,
						"ORGANIZER:mailto:alice@example.com",
						"ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:carol@external.test",
					]),
				);
				const stored = yield* (yield* InstanceService).findById(
					result.instanceId,
				);
				return {
					result,
					storedEtag: stored.etag,
					contentEtag: yield* etagOfStored(result.entityId),
				};
			}),
		);
		// SCHEDULE-STATUS was added, so the response must not carry an ETag
		expect(Option.isNone(out.result.etag)).toBe(true);
		expect(out.storedEtag).toBe(out.contentEtag);
	});

	it("moves a removed object to the trash with its content, so a restore brings it back", async () => {
		const out = await run((o) =>
			Effect.gen(function* () {
				const result = yield* create(o, "d.ics", calendar("d@x", [STAMP]));
				const instanceSvc = yield* InstanceService;
				const writer = yield* ObjectWriter;
				yield* writer.remove({
					actingPrincipalId: o.aliceId,
					instance: yield* instanceSvc.findById(result.instanceId),
					suppressReply: false,
				});
				const trash = yield* TrashService;
				yield* trash.restoreInstance(result.instanceId, o.aliceId);
				const componentRepo = yield* ComponentRepository;
				return yield* componentRepo.loadTree(result.entityId, "icalendar");
			}),
		);
		expect(Option.isSome(out)).toBe(true);
	});

	it("refuses an event that ends before it starts, whoever writes it", async () => {
		const exit = await run((o) =>
			Effect.exit(
				create(
					o,
					"e.ics",
					calendar("e@x", [STAMP]).replace(
						"DTEND:20300603T110000",
						"DTEND:20300603T090000",
					),
				),
			),
		);
		expect(exit._tag).toBe("Failure");
	});

	it("refuses a replace that takes another resource's UID", async () => {
		const exit = await run((o) =>
			Effect.gen(function* () {
				yield* create(o, "f.ics", calendar("f@x", [STAMP]));
				const second = yield* create(o, "g.ics", calendar("g@x", [STAMP]));
				const writer = yield* ObjectWriter;
				return yield* Effect.exit(
					writer.put({
						actingPrincipalId: o.aliceId,
						target: {
							kind: "replace",
							instance: yield* (yield* InstanceService).findById(
								second.instanceId,
							),
						},
						doc: yield* decodeICalendar(calendar("f@x", [STAMP])).pipe(
							Effect.orDie,
						),
						suppressReply: false,
					}),
				);
			}),
		);
		expect(exit._tag).toBe("Failure");
	});

	it("stores a missing DTSTAMP so the object it serves is valid", async () => {
		const stored = await run((o) =>
			Effect.gen(function* () {
				const result = yield* create(o, "h.ics", calendar("h@x", []));
				const componentRepo = yield* ComponentRepository;
				return yield* componentRepo.loadTree(
					EntityId(result.entityId),
					"icalendar",
				);
			}),
		);
		const vevent = Option.getOrThrow(stored).components[0];
		expect(vevent?.properties.some((p) => p.name === "DTSTAMP")).toBe(true);
	});
});
