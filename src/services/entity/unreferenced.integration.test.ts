// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { count, eq } from "drizzle-orm";
import { Effect, Layer } from "effect";
import type { IrComponent } from "#src/data/ir.ts";
import type { DatabaseClient } from "#src/db/client.ts";
import {
	davComponent,
	davEntity,
	davProperty,
} from "#src/db/drizzle/schema/index.ts";
import { runDbQuery } from "#src/db/query.ts";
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
import { ComponentRepositoryLive } from "#src/services/component/repository.live.ts";
import { ComponentRepository } from "#src/services/component/repository.ts";
import { InstanceRepositoryLive } from "#src/services/instance/repository.live.ts";
import { InstanceRepository } from "#src/services/instance/repository.ts";
import { UserRepositoryLive } from "#src/services/user/repository.live.ts";
import { UserRepository } from "#src/services/user/repository.ts";
import { runSuccess } from "#src/testing/effect.ts";
import { makePgliteDatabaseLayer } from "#src/testing/pglite.ts";
import { EntityRepositoryLive } from "./repository.live.ts";
import { EntityRepository } from "./repository.ts";

type Repos =
	| DatabaseClient
	| UserRepository
	| CollectionRepository
	| EntityRepository
	| ComponentRepository
	| InstanceRepository;

let layer: Layer.Layer<Repos, Error>;

beforeAll(() => {
	const db = makePgliteDatabaseLayer();
	layer = Layer.mergeAll(
		db,
		UserRepositoryLive.pipe(Layer.provide(db)),
		CollectionRepositoryLive.pipe(Layer.provide(db)),
		EntityRepositoryLive.pipe(Layer.provide(db)),
		ComponentRepositoryLive.pipe(Layer.provide(db)),
		InstanceRepositoryLive.pipe(Layer.provide(db)),
	);
});

const run = <A>(effect: Effect.Effect<A, unknown, Repos>): Promise<A> =>
	runSuccess(effect.pipe(Effect.orDie), layer);

const event = (summary: string): IrComponent => ({
	name: "VCALENDAR",
	properties: [],
	components: [
		{
			name: "VEVENT",
			properties: [
				{
					name: "UID",
					parameters: [],
					value: { type: "TEXT", value: `${summary}@test` },
					isKnown: true,
				},
				{
					name: "SUMMARY",
					parameters: [{ name: "LANGUAGE", value: "en" }],
					value: { type: "TEXT", value: summary },
					isKnown: true,
				},
			],
			components: [],
		},
	],
});

const makeCollection = Effect.fn("makeCollection")(function* (slug: string) {
	const { principal } = yield* (yield* UserRepository).create({
		slug: Slug(slug),
		email: Email(`${slug}@example.com`),
		credentials: [],
	});
	const row = yield* (yield* CollectionRepository).insert({
		ownerPrincipalId: PrincipalId(principal.id),
		collectionType: "calendar",
		slug: Slug(`${slug}-cal`),
	});
	return CollectionId(row.id);
});

const makeEntity = Effect.fn("makeEntity")(function* (summary: string) {
	const entity = yield* (yield* EntityRepository).insert({
		entityType: "icalendar",
		logicalUid: null,
	});
	const entityId = EntityId(entity.id);
	yield* (yield* ComponentRepository).insertTree(entityId, event(summary));
	return entityId;
});

const makeInstance = Effect.fn("makeInstance")(function* (
	collectionId: CollectionId,
	entityId: EntityId,
	slug: string,
) {
	const row = yield* (yield* InstanceRepository).insert({
		collectionId,
		entityId,
		contentType: "text/calendar",
		etag: `"${slug}"` as ETag,
		slug: Slug(slug),
	});
	return InstanceId(row.id);
});

const rowsOf = Effect.fn("rowsOf")(function* (entityId: EntityId) {
	const [entities, components, properties] = yield* Effect.all([
		runDbQuery((db) =>
			db
				.select({ n: count() })
				.from(davEntity)
				.where(eq(davEntity.id, entityId)),
		),
		runDbQuery((db) =>
			db
				.select({ n: count() })
				.from(davComponent)
				.where(eq(davComponent.entityId, entityId)),
		),
		runDbQuery((db) =>
			db
				.select({ n: count() })
				.from(davProperty)
				.innerJoin(davComponent, eq(davComponent.id, davProperty.componentId))
				.where(eq(davComponent.entityId, entityId)),
		),
	]);
	return {
		entities: entities[0]?.n ?? 0,
		components: components[0]?.n ?? 0,
		properties: properties[0]?.n ?? 0,
	};
});

describe("component tree and entity lifetime (integration)", () => {
	it("leaves only the new tree after a replace", async () => {
		const rows = await run(
			Effect.gen(function* () {
				const entityId = yield* makeEntity("first");
				const components = yield* ComponentRepository;
				yield* components.deleteByEntity(entityId);
				yield* components.insertTree(entityId, event("second"));
				return yield* rowsOf(entityId);
			}),
		);
		expect(rows).toEqual({ entities: 1, components: 2, properties: 2 });
	});

	it("removes the entity and its tree when its instance is purged", async () => {
		const rows = await run(
			Effect.gen(function* () {
				const collectionId = yield* makeCollection("purge-one");
				const entityId = yield* makeEntity("gone");
				const instanceId = yield* makeInstance(
					collectionId,
					entityId,
					"gone.ics",
				);
				yield* (yield* InstanceRepository).hardDelete(instanceId);
				return yield* rowsOf(entityId);
			}),
		);
		expect(rows).toEqual({ entities: 0, components: 0, properties: 0 });
	});

	it("keeps an entity another instance still uses", async () => {
		const rows = await run(
			Effect.gen(function* () {
				const collectionId = yield* makeCollection("purge-shared");
				const entityId = yield* makeEntity("shared");
				const first = yield* makeInstance(collectionId, entityId, "a.ics");
				yield* makeInstance(collectionId, entityId, "b.ics");
				yield* (yield* InstanceRepository).hardDelete(first);
				return yield* rowsOf(entityId);
			}),
		);
		expect(rows).toEqual({ entities: 1, components: 2, properties: 2 });
	});

	it("removes the entities of a purged collection's instances", async () => {
		const rows = await run(
			Effect.gen(function* () {
				const collectionId = yield* makeCollection("purge-all");
				const entityId = yield* makeEntity("in-collection");
				yield* makeInstance(collectionId, entityId, "x.ics");
				yield* (yield* CollectionRepository).hardDelete(collectionId);
				return yield* rowsOf(entityId);
			}),
		);
		expect(rows).toEqual({ entities: 0, components: 0, properties: 0 });
	});
});
