// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { Effect, Layer, Option } from "effect";
import type { CollectionType } from "#src/db/drizzle/schema/index.ts";
import {
	CollectionId,
	EntityId,
	InstanceId,
	PrincipalId,
} from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email, type ETag } from "#src/domain/types/strings.ts";
import { CollectionRepositoryLive } from "#src/services/collection/repository.live.ts";
import { CollectionRepository } from "#src/services/collection/repository.ts";
import { EntityRepositoryLive } from "#src/services/entity/repository.live.ts";
import { EntityRepository } from "#src/services/entity/repository.ts";
import { InstanceRepositoryLive } from "#src/services/instance/repository.live.ts";
import { InstanceRepository } from "#src/services/instance/repository.ts";
import { UserRepositoryLive } from "#src/services/user/repository.live.ts";
import { UserRepository } from "#src/services/user/repository.ts";
import { runSuccess } from "#src/testing/effect.ts";
import { makePgliteDatabaseLayer } from "#src/testing/pglite.ts";
import { PrincipalRepositoryLive } from "./repository.live.ts";
import {
	PrincipalRepository,
	type PrincipalTreeSegments,
	type ResolvedPrincipalTree,
} from "./repository.ts";

type Repos =
	| PrincipalRepository
	| UserRepository
	| CollectionRepository
	| EntityRepository
	| InstanceRepository;

let layer: Layer.Layer<Repos, Error>;

beforeAll(() => {
	const db = makePgliteDatabaseLayer();
	layer = Layer.mergeAll(
		PrincipalRepositoryLive.pipe(Layer.provide(db)),
		UserRepositoryLive.pipe(Layer.provide(db)),
		CollectionRepositoryLive.pipe(Layer.provide(db)),
		EntityRepositoryLive.pipe(Layer.provide(db)),
		InstanceRepositoryLive.pipe(Layer.provide(db)),
	);
});

const run = <A>(effect: Effect.Effect<A, unknown, Repos>): Promise<A> =>
	runSuccess(effect.pipe(Effect.orDie), layer);

const makeUser = (slug: string) =>
	UserRepository.pipe(
		Effect.flatMap((r) =>
			r.create({
				slug: Slug(slug),
				email: Email(`${slug}@example.com`),
				credentials: [],
			}),
		),
		Effect.map(({ principal }) => PrincipalId(principal.id)),
	);

const makeCollection = (
	owner: PrincipalId,
	slug: string,
	collectionType: CollectionType = "calendar",
) =>
	CollectionRepository.pipe(
		Effect.flatMap((r) =>
			r.insert({ ownerPrincipalId: owner, collectionType, slug: Slug(slug) }),
		),
		Effect.map((row) => CollectionId(row.id)),
	);

const makeInstance = Effect.fn("makeInstance")(function* (
	collectionId: CollectionId,
	slug: string,
) {
	const entity = yield* (yield* EntityRepository).insert({
		entityType: "icalendar",
		logicalUid: null,
	});
	const row = yield* (yield* InstanceRepository).insert({
		collectionId,
		entityId: EntityId(entity.id),
		contentType: "text/calendar",
		etag: `"${slug}"` as ETag,
		slug: Slug(slug),
	});
	return InstanceId(row.id);
});

const resolve = (segments: {
	readonly principal: string;
	readonly collection?: string;
	readonly collectionType?: CollectionType;
	readonly instance?: string;
}) =>
	PrincipalRepository.pipe(
		Effect.flatMap((r) =>
			r.resolveTree({
				principal: segments.principal,
				collection: Option.map(
					Option.fromNullishOr(segments.collection),
					(segment) => ({
						segment,
						collectionType: segments.collectionType ?? "calendar",
					}),
				),
				instance: Option.fromNullishOr(segments.instance),
			} satisfies PrincipalTreeSegments),
		),
	);

const tree = (
	principalId: PrincipalId,
	collectionId?: CollectionId,
	instanceId?: InstanceId,
): Option.Option<ResolvedPrincipalTree> =>
	Option.some({
		principalId,
		collectionId: Option.fromNullishOr(collectionId),
		instanceId: Option.fromNullishOr(instanceId),
	});

describe("PrincipalRepository.resolveTree (integration)", () => {
	it("resolves every level by slug and by id", async () => {
		const result = await run(
			Effect.gen(function* () {
				const owner = yield* makeUser("rt-owner");
				const cal = yield* makeCollection(owner, "rt-cal");
				const inst = yield* makeInstance(cal, "rt-event.ics");
				return {
					expected: tree(owner, cal, inst),
					bySlug: yield* resolve({
						principal: "rt-owner",
						collection: "rt-cal",
						instance: "rt-event.ics",
					}),
					byId: yield* resolve({
						principal: owner,
						collection: cal,
						instance: inst,
					}),
				};
			}),
		);
		expect(result.bySlug).toEqual(result.expected);
		expect(result.byId).toEqual(result.expected);
	});

	it("is none for an unknown principal and leaves missing levels empty", async () => {
		const result = await run(
			Effect.gen(function* () {
				const owner = yield* makeUser("rt-sparse");
				const cal = yield* makeCollection(owner, "rt-sparse-cal");
				return {
					owner,
					cal,
					unknown: yield* resolve({ principal: "rt-nobody" }),
					noCollection: yield* resolve({
						principal: "rt-sparse",
						collection: "rt-missing",
						instance: "x.ics",
					}),
					noInstance: yield* resolve({
						principal: "rt-sparse",
						collection: "rt-sparse-cal",
						instance: "missing.ics",
					}),
				};
			}),
		);
		expect(result.unknown).toEqual(Option.none());
		expect(result.noCollection).toEqual(tree(result.owner));
		expect(result.noInstance).toEqual(tree(result.owner, result.cal));
	});

	it("prefers an id match, and falls back to the slug for a UUID-shaped slug", async () => {
		const result = await run(
			Effect.gen(function* () {
				const owner = yield* makeUser("rt-uuid");
				const byIdCal = yield* makeCollection(owner, "rt-uuid-a");
				// A second collection whose slug is the first one's id
				const slugCal = yield* makeCollection(owner, byIdCal);
				const uuidSlug = crypto.randomUUID();
				const uuidNamed = yield* makeCollection(owner, uuidSlug);
				return {
					owner,
					byIdCal,
					uuidNamed,
					slugCal,
					idWins: yield* resolve({ principal: "rt-uuid", collection: byIdCal }),
					slugFallback: yield* resolve({
						principal: "rt-uuid",
						collection: uuidSlug,
					}),
				};
			}),
		);
		expect(result.idWins).toEqual(tree(result.owner, result.byIdCal));
		expect(result.slugFallback).toEqual(tree(result.owner, result.uuidNamed));
	});

	it("never resolves another principal's collection or another collection's instance", async () => {
		const result = await run(
			Effect.gen(function* () {
				const owner = yield* makeUser("rt-mine");
				const other = yield* makeUser("rt-theirs");
				const mine = yield* makeCollection(owner, "rt-mine-cal");
				const theirs = yield* makeCollection(other, "rt-theirs-cal");
				const theirEvent = yield* makeInstance(theirs, "rt-theirs.ics");
				return {
					owner,
					mine,
					foreignCollection: yield* resolve({
						principal: "rt-mine",
						collection: theirs,
					}),
					foreignInstance: yield* resolve({
						principal: "rt-mine",
						collection: "rt-mine-cal",
						instance: theirEvent,
					}),
				};
			}),
		);
		expect(result.foreignCollection).toEqual(tree(result.owner));
		expect(result.foreignInstance).toEqual(tree(result.owner, result.mine));
	});

	it("checks the collection type for a slug but not for an id", async () => {
		const result = await run(
			Effect.gen(function* () {
				const owner = yield* makeUser("rt-typed");
				const book = yield* makeCollection(owner, "rt-book", "addressbook");
				return {
					owner,
					book,
					wrongTypeSlug: yield* resolve({
						principal: "rt-typed",
						collection: "rt-book",
						collectionType: "calendar",
					}),
					wrongTypeId: yield* resolve({
						principal: "rt-typed",
						collection: book,
						collectionType: "calendar",
					}),
				};
			}),
		);
		expect(result.wrongTypeSlug).toEqual(tree(result.owner));
		expect(result.wrongTypeId).toEqual(tree(result.owner, result.book));
	});

	it("skips soft-deleted collections and instances", async () => {
		const result = await run(
			Effect.gen(function* () {
				const owner = yield* makeUser("rt-deleted");
				const kept = yield* makeCollection(owner, "rt-kept");
				const gone = yield* makeCollection(owner, "rt-gone");
				const goneEvent = yield* makeInstance(kept, "rt-gone.ics");
				yield* (yield* CollectionRepository).softDelete(gone);
				yield* (yield* InstanceRepository).softDelete(goneEvent);
				return {
					owner,
					kept,
					collection: yield* resolve({
						principal: "rt-deleted",
						collection: "rt-gone",
					}),
					instance: yield* resolve({
						principal: "rt-deleted",
						collection: "rt-kept",
						instance: "rt-gone.ics",
					}),
				};
			}),
		);
		expect(result.collection).toEqual(tree(result.owner));
		expect(result.instance).toEqual(tree(result.owner, result.kept));
	});
});
