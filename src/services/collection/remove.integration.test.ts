// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, type Layer, ManagedRuntime, Option } from "effect";
import { decodeICalendar } from "#src/data/icalendar/codec.ts";
import { CollectionId, EntityId, PrincipalId } from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email } from "#src/domain/types/strings.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { InstanceRepository } from "#src/services/instance/repository.ts";
import { ObjectWriter } from "#src/services/object-writer/service.ts";
import { ProvisioningService } from "#src/services/provisioning/index.ts";
import { TrashService } from "#src/services/trash/service.ts";
import { makeScriptRunnerLayer } from "#src/testing/script-runner/layer.ts";
import { removeCollection } from "./remove.ts";
import { CollectionService } from "./service.ts";

const EVENT = [
	"BEGIN:VCALENDAR",
	"VERSION:2.0",
	"PRODID:-//test//EN",
	"BEGIN:VEVENT",
	"UID:keep@example.com",
	"DTSTAMP:20300101T000000Z",
	"DTSTART:20300603T100000Z",
	"SUMMARY:Kept",
	"END:VEVENT",
	"END:VCALENDAR",
	"",
].join("\r\n");

type Services = Layer.Success<ReturnType<typeof makeScriptRunnerLayer>>;

const run = async <A, E>(effect: Effect.Effect<A, E, Services>) => {
	const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
	try {
		return await runtime.runPromise(effect);
	} finally {
		await runtime.dispose();
	}
};

// Alice, a second calendar of hers holding one event, and her default calendar
const setup = Effect.fn("test.setup")(function* () {
	const alice = yield* (yield* ProvisioningService)
		.provisionUser({
			email: Email("alice@example.com"),
			name: "Alice",
			slug: Slug("alice"),
		})
		.pipe(Effect.orDie);
	const aliceId = PrincipalId(alice.user.principal.id);
	const collections = yield* CollectionService;
	const work = yield* collections.create({
		ownerPrincipalId: aliceId,
		collectionType: "calendar",
		slug: Slug("work"),
	});
	const written = yield* (yield* ObjectWriter).put({
		actingPrincipalId: aliceId,
		target: {
			kind: "create",
			collectionId: CollectionId(work.id),
			slug: Slug("keep.ics"),
		},
		doc: yield* decodeICalendar(EVENT).pipe(Effect.orDie),
		suppressReply: false,
	});
	return {
		aliceId,
		work,
		entityId: written.entityId,
		primary: yield* collections.findById(CollectionId(alice.calendar.id)),
	};
});

describe("removeCollection (integration)", () => {
	it("keeps a removed collection's members, so restoring it brings them back", async () => {
		const out = await run(
			Effect.gen(function* () {
				const s = yield* setup();
				yield* removeCollection(s.work);
				yield* (yield* TrashService).restoreCollection(
					CollectionId(s.work.id),
					s.aliceId,
				);
				const members = yield* (yield* InstanceRepository).listByCollection(
					CollectionId(s.work.id),
				);
				const tree = yield* (yield* ComponentRepository).loadTree(
					EntityId(s.entityId),
					"icalendar",
				);
				return { members: members.length, stored: Option.isSome(tree) };
			}),
		);
		expect(out).toEqual({ members: 1, stored: true });
	});

	it("refuses the schedule-default-calendar (RFC 6638 §4.3)", async () => {
		const exit = await run(
			Effect.gen(function* () {
				const s = yield* setup();
				return yield* Effect.exit(removeCollection(s.primary));
			}),
		);
		expect(exit._tag).toBe("Failure");
	});
});
