// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, ManagedRuntime, Option, Redacted } from "effect";
import { Temporal } from "temporal-polyfill";
import { randomBase64Url } from "#src/data/base64url.ts";
import { pushOutbox } from "#src/db/drizzle/schema/push.ts";
import { runDbQuery } from "#src/db/query.ts";
import {
	CollectionId,
	PrincipalId as makePrincipalId,
	type PrincipalId,
} from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email } from "#src/domain/types/strings.ts";
import { ProvisioningService } from "#src/services/provisioning/index.ts";
import { parsePushResourceUrl } from "#src/services/push/push-resource-url.ts";
import {
	PushRepository,
	type PushSubscriptionInput,
} from "#src/services/push/repository.ts";
import type {
	PushDepth,
	PushResourceRow,
} from "#src/services/push/resource.ts";
import { makeScriptRunnerLayer } from "#src/testing/script-runner/layer.ts";

const NOW = Temporal.Instant.from("2026-09-22T12:00:00Z");
const LATER = NOW.add({ hours: 24 });

const pushUrl = (raw: string) => {
	const parsed = Option.getOrUndefined(parsePushResourceUrl(raw));
	if (parsed === undefined) {
		throw new Error(`test used an invalid push resource: ${raw}`);
	}
	return parsed;
};

const setup = Effect.fn("push.repo.test.setup")(function* () {
	const prov = yield* ProvisioningService;
	const alice = yield* prov
		.provisionUser({
			email: Email("alice@example.com"),
			name: "Alice",
			slug: Slug("alice"),
		})
		.pipe(Effect.orDie);
	const resource: PushResourceRow = {
		resourceType: "collection",
		resourceId: CollectionId(alice.calendar.id),
	};
	// Provisioning fires the home-set triggers; start each case from empty
	yield* runDbQuery((db) => db.delete(pushOutbox));
	return {
		resource,
		principalId: makePrincipalId(alice.user.principal.id),
	};
});

interface SubscriptionOptions {
	readonly resource: PushResourceRow;
	readonly ownerPrincipalId: PrincipalId;
	readonly endpoint: string;
	readonly propertyDepth?: PushDepth;
	readonly expiresAt?: Temporal.Instant;
}

const subscriptionInput = (
	options: SubscriptionOptions,
): PushSubscriptionInput => ({
	resource: options.resource,
	ownerPrincipalId: options.ownerPrincipalId,
	pushResource: pushUrl(options.endpoint),
	contentEncoding: "aes128gcm",
	p256dh: randomBase64Url(65),
	authSecret: randomBase64Url(16),
	contentDepth: Option.some(1),
	propertyDepth: Option.fromNullishOr(options.propertyDepth),
	propertyProps: Option.none(),
	expiresAt: options.expiresAt ?? LATER,
});

const enqueue = Effect.fn("push.repo.test.enqueue")(function* (
	resource: PushResourceRow,
	count: number,
) {
	yield* runDbQuery((db) =>
		db.insert(pushOutbox).values(
			Array.from({ length: count }, (_, i) => ({
				resourceType: resource.resourceType,
				resourceId: resource.resourceId,
				kind: "content" as const,
				syncToken: i + 1,
			})),
		),
	);
});

describe("PushRepository", () => {
	it("updates rather than duplicates when the same push resource re-registers", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const { resource, principalId } = yield* setup();
					const repo = yield* PushRepository;
					const endpoint = "https://up.example.net/abc";
					const first = yield* repo
						.upsertSubscription(
							subscriptionInput({
								resource,
								ownerPrincipalId: principalId,
								endpoint,
							}),
						)
						.pipe(Effect.orDie);
					const second = yield* repo
						.upsertSubscription(
							subscriptionInput({
								resource,
								ownerPrincipalId: principalId,
								endpoint,
								propertyDepth: 0,
							}),
						)
						.pipe(Effect.orDie);
					const all = yield* repo
						.listSubscriptionsForResource(resource, NOW)
						.pipe(Effect.orDie);
					return { first, second, all };
				}).pipe(Effect.orDie),
			);
			expect(result.second.id).toBe(result.first.id);
			expect(result.all).toHaveLength(1);
			expect(result.all[0]?.propertyDepth).toBe(0);
		} finally {
			await runtime.dispose();
		}
	});

	it("scopes deletion of a registration to its owner", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const { resource, principalId } = yield* setup();
					const repo = yield* PushRepository;
					const row = yield* repo
						.upsertSubscription(
							subscriptionInput({
								resource,
								ownerPrincipalId: principalId,
								endpoint: "https://up.example.net/abc",
							}),
						)
						.pipe(Effect.orDie);
					const stranger = makePrincipalId(
						"00000000-0000-7000-8000-0000000000ff",
					);
					const byStranger = yield* repo
						.deleteSubscription(row.id, stranger)
						.pipe(Effect.orDie);
					const byOwner = yield* repo
						.deleteSubscription(row.id, principalId)
						.pipe(Effect.orDie);
					const again = yield* repo
						.deleteSubscription(row.id, principalId)
						.pipe(Effect.orDie);
					return { byStranger, byOwner, again };
				}).pipe(Effect.orDie),
			);
			expect(result.byStranger).toBe(false);
			expect(result.byOwner).toBe(true);
			expect(result.again).toBe(false);
		} finally {
			await runtime.dispose();
		}
	});

	it("never returns an expired subscription", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const { resource, principalId } = yield* setup();
					const repo = yield* PushRepository;
					yield* repo
						.upsertSubscription(
							subscriptionInput({
								resource,
								ownerPrincipalId: principalId,
								endpoint: "https://up.example.net/expired",
								expiresAt: NOW.subtract({ hours: 1 }),
							}),
						)
						.pipe(Effect.orDie);
					const active = yield* repo
						.listSubscriptionsForResource(resource, NOW)
						.pipe(Effect.orDie);
					const purged = yield* repo.deleteExpired(NOW).pipe(Effect.orDie);
					return { active, purged };
				}).pipe(Effect.orDie),
			);
			expect(result.active).toHaveLength(0);
			expect(result.purged).toBe(1);
		} finally {
			await runtime.dispose();
		}
	});

	it("claims a resource's whole backlog in one pass", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const { resource } = yield* setup();
					const repo = yield* PushRepository;
					yield* enqueue(resource, 50);
					const claimed = yield* repo.claimOutbox(10).pipe(Effect.orDie);
					const leftover = yield* runDbQuery((db) =>
						db.select().from(pushOutbox),
					);
					return { claimed, leftover };
				}).pipe(Effect.orDie),
			);
			expect(result.claimed).toHaveLength(50);
			expect(result.leftover).toHaveLength(0);
		} finally {
			await runtime.dispose();
		}
	});

	it("hands each resource to exactly one concurrent claimer", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const { resource, principalId } = yield* setup();
					const repo = yield* PushRepository;
					const second: PushResourceRow = {
						resourceType: "home-cal",
						resourceId: principalId,
					};
					yield* enqueue(resource, 5);
					yield* enqueue(second, 5);
					const [a, b] = yield* Effect.all(
						[repo.claimOutbox(10), repo.claimOutbox(10)],
						{ concurrency: 2 },
					).pipe(Effect.orDie);
					const leftover = yield* runDbQuery((db) =>
						db.select().from(pushOutbox),
					);
					return { total: a.length + b.length, leftover };
				}).pipe(Effect.orDie),
			);
			// Every row is delivered exactly once, and none is left behind
			expect(result.total).toBe(10);
			expect(result.leftover).toHaveLength(0);
		} finally {
			await runtime.dispose();
		}
	});

	it("never overwrites the key, so racing callers agree", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const repo = yield* PushRepository;
					// Building the layer already minted a key; these calls must
					// return that one rather than replacing it
					const existing = yield* repo.findServerKey.pipe(Effect.orDie);
					const [first, secondKey] = yield* Effect.all(
						[
							repo.ensureServerKey({
								vapidPublicKey: "public-one",
								vapidPrivateKey: Redacted.make("private-one"),
								topicKey: Redacted.make("topic-one"),
							}),
							repo.ensureServerKey({
								vapidPublicKey: "public-two",
								vapidPrivateKey: Redacted.make("private-two"),
								topicKey: Redacted.make("topic-two"),
							}),
						],
						{ concurrency: 2 },
					).pipe(Effect.orDie);
					return { existing, first, secondKey };
				}).pipe(Effect.orDie),
			);
			const original = Option.getOrThrow(result.existing);
			expect(result.first.id).toBe(original.id);
			expect(result.secondKey.id).toBe(original.id);
			expect(result.first.vapidPublicKey).toBe(original.vapidPublicKey);
			expect(result.secondKey.vapidPublicKey).toBe(original.vapidPublicKey);
		} finally {
			await runtime.dispose();
		}
	});
});
