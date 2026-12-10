// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { PgClient } from "@effect/sql-pg";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Fiber, ManagedRuntime, Stream } from "effect";
import { makePgliteDatabaseLayer } from "#src/testing/pglite.ts";

// @effect/sql-pg's listen drops a notification with an empty payload, so a worker woken by one would only ever run on its sweep; PGlite delivers either, which is why this asserts on the payload itself
const firstPayload = (channel: string, fire: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const sql = yield* PgClient.PgClient;
		const received = yield* sql
			.listen(channel)
			.pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped);
		yield* Effect.sleep("50 millis");
		for (const statement of fire) {
			yield* sql.unsafe(statement);
		}
		const [payload] = yield* Fiber.join(received);
		return payload;
	}).pipe(Effect.scoped, Effect.timeout("5 seconds"));

const run = async <A, E>(effect: Effect.Effect<A, E, PgClient.PgClient>) => {
	const runtime = ManagedRuntime.make(makePgliteDatabaseLayer());
	try {
		return await runtime.runPromise(effect);
	} finally {
		await runtime.dispose();
	}
};

describe("wake-up notifications (integration)", () => {
	it("WebDAV-Push wakes its listener with a non-empty payload", async () => {
		const payload = await run(
			firstPayload("shuriken_push", [
				"select push_enqueue('home-cal', gen_random_uuid(), 'content', 1)",
			]),
		);
		expect(payload).not.toBe("");
	});

	it("the iMIP outbox wakes its worker with a non-empty payload", async () => {
		const payload = await run(
			firstPayload("shuriken_imip", [
				"create temp table wake (x int)",
				"create trigger wake_after_insert after insert on wake for each statement execute function notify_imip_outbox()",
				"insert into wake values (1)",
			]),
		);
		expect(payload).not.toBe("");
	});
});
