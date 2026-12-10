// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Duration, Effect, Layer, ManagedRuntime, Option } from "effect";
import { Temporal } from "temporal-polyfill";
import { davScheduleMessage } from "#src/db/drizzle/schema/index.ts";
import { runDbQuery } from "#src/db/query.ts";
import { CollectionId, EntityId, UserId } from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email } from "#src/domain/types/strings.ts";
import { EntityRepository } from "#src/services/entity/index.ts";
import { ProvisioningService } from "#src/services/provisioning/index.ts";
import { makeScriptRunnerLayer } from "#src/testing/script-runner/layer.ts";
import {
	attemptDelivered,
	attemptFailed,
	attemptRetry,
} from "./attempt-outcome.ts";
import { SchedulingRepositoryLive } from "./repository.live.ts";
import { SchedulingRepository } from "./repository.ts";
import type { QueuedScheduleMessage } from "./types.ts";

const LEASE = Duration.hours(1);

const makeRuntime = () =>
	ManagedRuntime.make(
		Layer.provideMerge(SchedulingRepositoryLive, makeScriptRunnerLayer()),
	);

// Alice's inbox and one calendar object, the context every queued message needs
const setup = Effect.fn("test.setup")(function* () {
	const prov = yield* ProvisioningService;
	const entities = yield* EntityRepository;
	const alice = yield* prov
		.provisionUser({
			email: Email("alice@example.com"),
			name: "Alice",
			slug: Slug("alice"),
		})
		.pipe(Effect.orDie);
	const entity = yield* entities.insert({
		entityType: "icalendar",
		logicalUid: "outbox@example.com",
	});
	return {
		inbox: CollectionId(alice.inbox.id),
		userId: UserId(alice.user.user.id),
		entityId: EntityId(entity.id),
	};
});

type Setup = Effect.Success<ReturnType<typeof setup>>;

const message = (
	ctx: Setup,
	subject: string,
	overrides: Partial<QueuedScheduleMessage> = {},
): QueuedScheduleMessage => ({
	collectionId: ctx.inbox,
	entityId: Option.some(ctx.entityId),
	sender: "mailto:alice@example.com",
	recipient: "mailto:carol@external.test",
	method: "REQUEST",
	senderUserId: ctx.userId,
	payload: {
		to: ["carol@external.test"],
		subject,
		text: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
		contentType: "text/calendar; method=REQUEST; charset=utf-8",
	},
	supersedes: true,
	...overrides,
});

const subjects = (
	claimed: ReadonlyArray<{ readonly payload: { readonly subject: string } }>,
) => claimed.map((m) => m.payload.subject).sort();

describe("SchedulingRepository outbox (integration)", () => {
	it("claims a queued message once, leasing it until the lease runs out", async () => {
		const runtime = makeRuntime();
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const ctx = yield* setup();
					const repo = yield* SchedulingRepository;
					yield* repo.queueMessage(message(ctx, "Invitation: Sync"));
					const first = yield* repo.claimDue(10, LEASE);
					const whileLeased = yield* repo.claimDue(10, LEASE);
					return { first, whileLeased };
				}),
			);
			expect(result.first.length).toBe(1);
			expect(result.first[0]?.payload.subject).toBe("Invitation: Sync");
			expect(result.first[0]?.attempts).toBe(1);
			expect(result.first[0]?.recipient).toBe("mailto:carol@external.test");
			expect(result.whileLeased).toEqual([]);
		} finally {
			await runtime.dispose();
		}
	});

	it("hands a message out again once its lease has run out", async () => {
		const runtime = makeRuntime();
		try {
			const again = await runtime.runPromise(
				Effect.gen(function* () {
					const ctx = yield* setup();
					const repo = yield* SchedulingRepository;
					yield* repo.queueMessage(message(ctx, "Invitation: Sync"));
					yield* repo.claimDue(10, Duration.zero);
					return yield* repo.claimDue(10, LEASE);
				}),
			);
			expect(again.length).toBe(1);
			expect(again[0]?.attempts).toBe(2);
		} finally {
			await runtime.dispose();
		}
	});

	it("withdraws a recipient's older pending message, unless the new one is about one occurrence", async () => {
		const runtime = makeRuntime();
		try {
			const claimed = await runtime.runPromise(
				Effect.gen(function* () {
					const ctx = yield* setup();
					const repo = yield* SchedulingRepository;
					yield* repo.queueMessage(message(ctx, "first"));
					yield* repo.queueMessage(
						message(ctx, "second", {
							recipient: "mailto:Carol@External.Test",
						}),
					);
					yield* repo.queueMessage(
						message(ctx, "one occurrence", { supersedes: false }),
					);
					return yield* repo.claimDue(10, LEASE);
				}),
			);
			expect(subjects(claimed)).toEqual(["one occurrence", "second"]);
		} finally {
			await runtime.dispose();
		}
	});

	it("records each attempt's outcome", async () => {
		const runtime = makeRuntime();
		try {
			const due = await runtime.runPromise(
				Effect.gen(function* () {
					const ctx = yield* setup();
					const repo = yield* SchedulingRepository;
					for (const subject of [
						"delivered",
						"failed",
						"retry now",
						"retry later",
					]) {
						yield* repo.queueMessage(
							message(ctx, subject, {
								recipient: `mailto:${subject.replace(" ", "-")}@external.test`,
							}),
						);
					}
					const now = Temporal.Now.instant();
					for (const m of yield* repo.claimDue(10, LEASE)) {
						const outcome = {
							delivered: attemptDelivered(),
							failed: attemptFailed("rejected"),
							"retry now": attemptRetry(
								now.subtract({ minutes: 1 }),
								"timeout",
							),
							"retry later": attemptRetry(now.add({ hours: 1 }), "timeout"),
						}[m.payload.subject];
						if (outcome !== undefined) {
							yield* repo.recordAttempt(m.id, outcome);
						}
					}
					return yield* repo.claimDue(10, LEASE);
				}),
			);
			expect(subjects(due)).toEqual(["retry now"]);
		} finally {
			await runtime.dispose();
		}
	});

	it("reports a claimed message withdrawn by a newer one as no longer current", async () => {
		const runtime = makeRuntime();
		try {
			const current = await runtime.runPromise(
				Effect.gen(function* () {
					const ctx = yield* setup();
					const repo = yield* SchedulingRepository;
					yield* repo.queueMessage(message(ctx, "older"));
					const [claimed] = yield* repo.claimDue(10, LEASE);
					yield* repo.queueMessage(message(ctx, "newer"));
					if (claimed === undefined) {
						return yield* Effect.die("nothing was claimed");
					}
					return yield* repo.recordAttempt(claimed.id, attemptDelivered());
				}),
			);
			expect(current).toBe(false);
		} finally {
			await runtime.dispose();
		}
	});

	it("fails a message whose payload is not a mail message instead of handing it out", async () => {
		const runtime = makeRuntime();
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const ctx = yield* setup();
					const repo = yield* SchedulingRepository;
					yield* runDbQuery((db) =>
						db.insert(davScheduleMessage).values({
							collectionId: ctx.inbox,
							entityId: ctx.entityId,
							sender: "mailto:alice@example.com",
							recipient: "mailto:carol@external.test",
							method: "REQUEST",
							senderUserId: ctx.userId,
							payload: { not: "a message" },
						}),
					);
					const claimed = yield* repo.claimDue(10, Duration.zero);
					const rows = yield* runDbQuery((db) =>
						db.select().from(davScheduleMessage),
					);
					return { claimed, statuses: rows.map((r) => r.status) };
				}),
			);
			expect(result.claimed).toEqual([]);
			expect(result.statuses).toEqual(["failed"]);
		} finally {
			await runtime.dispose();
		}
	});
});
