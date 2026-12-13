// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { Effect, Layer, Option } from "effect";
import { DatabaseClient } from "#src/db/client.ts";
import {
	davCollection,
	davInstance,
	principal,
	user,
} from "#src/db/drizzle/schema/index.ts";
import { preparedQuery, runDbQuery } from "#src/db/query.ts";
import { DatabaseError } from "#src/domain/errors.ts";
import {
	CollectionId,
	InstanceId,
	isUuid,
	PrincipalId,
	type UserId,
	type UuidString,
} from "#src/domain/ids.ts";
import type { Slug } from "#src/domain/types/path.ts";
import type { Email } from "#src/domain/types/strings.ts";
import { traced } from "#src/observability/traced.ts";
import {
	type PrincipalPropertyChanges,
	PrincipalRepository,
	type PrincipalRow,
	type PrincipalTreeSegments,
	type ResolvedPrincipalTree,
	type UserRow,
} from "./repository.ts";

// ---------------------------------------------------------------------------
// PrincipalRepository — Drizzle implementation
// ---------------------------------------------------------------------------

const findById = traced("PrincipalRepository.findById")(
	function* (id: PrincipalId) {
		yield* Effect.annotateCurrentSpan({ "principal.id": id });
		yield* Effect.logTrace("repo.principal.findById", { id });
		return yield* runDbQuery((db) =>
			db
				.select()
				.from(principal)
				.innerJoin(user, eq(user.principalId, principal.id))
				.where(and(eq(principal.id, id), isNull(principal.deletedAt)))
				.limit(1),
		).pipe(
			Effect.map((r) =>
				Option.fromNullishOr(
					r[0] ? { principal: r[0].principal, user: r[0].user } : null,
				),
			),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.principal.findById failed", e.cause),
	),
);

const findBySlug = traced("PrincipalRepository.findBySlug")(
	function* (slug: Slug) {
		yield* Effect.annotateCurrentSpan({ "principal.slug": slug });
		yield* Effect.logTrace("repo.principal.findBySlug", { slug });
		return yield* runDbQuery((db) =>
			db
				.select()
				.from(principal)
				.innerJoin(user, eq(user.principalId, principal.id))
				.where(and(eq(principal.slug, slug), isNull(principal.deletedAt)))
				.limit(1),
		).pipe(
			Effect.map((r) =>
				Option.fromNullishOr(
					r[0] ? { principal: r[0].principal, user: r[0].user } : null,
				),
			),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.principal.findBySlug failed", e.cause),
	),
);

const principalById = preparedQuery(["id"], (db, p) =>
	db
		.select()
		.from(principal)
		.where(and(eq(principal.id, p("id")), isNull(principal.deletedAt)))
		.limit(1)
		.prepare(),
);

// Each level takes its id match if any, else its slug match, as a segment-by-segment walk does; every branch is an index equality
const principalTree = preparedQuery(
	[
		"principalId",
		"principalSlug",
		"collectionId",
		"collectionSlug",
		"collectionType",
		"instanceId",
		"instanceSlug",
	],
	(db, p) =>
		db
			.select({
				principalId: sql<UuidString>`p.id`,
				collectionId: sql<UuidString | null>`c.id`,
				instanceId: sql<UuidString | null>`i.id`,
			})
			.from(sql`(
				(SELECT ${principal.id} FROM ${principal}
					WHERE ${principal.id} = ${p("principalId")} AND ${principal.deletedAt} IS NULL)
				UNION ALL
				(SELECT ${principal.id} FROM ${principal}
					WHERE ${principal.slug} = ${p("principalSlug")} AND ${principal.deletedAt} IS NULL)
				LIMIT 1
			) p
			LEFT JOIN LATERAL (
				(SELECT ${davCollection.id} FROM ${davCollection}
					WHERE ${davCollection.id} = ${p("collectionId")}
						AND ${davCollection.ownerPrincipalId} = p.id AND ${davCollection.deletedAt} IS NULL)
				UNION ALL
				(SELECT ${davCollection.id} FROM ${davCollection}
					WHERE ${davCollection.ownerPrincipalId} = p.id
						AND ${davCollection.collectionType} = ${p("collectionType")}
						AND ${davCollection.slug} = ${p("collectionSlug")} AND ${davCollection.deletedAt} IS NULL)
				LIMIT 1
			) c ON true
			LEFT JOIN LATERAL (
				(SELECT ${davInstance.id} FROM ${davInstance}
					WHERE ${davInstance.id} = ${p("instanceId")}
						AND ${davInstance.collectionId} = c.id AND ${davInstance.deletedAt} IS NULL)
				UNION ALL
				(SELECT ${davInstance.id} FROM ${davInstance}
					WHERE ${davInstance.collectionId} = c.id
						AND ${davInstance.slug} = ${p("instanceSlug")} AND ${davInstance.deletedAt} IS NULL)
				LIMIT 1
			) i ON true`)
			.prepare(),
);

const uuidOrNull = (segment: string | null): string | null =>
	segment !== null && isUuid(segment) ? segment : null;

const resolveTree = traced("PrincipalRepository.resolveTree")(
	function* (segments: PrincipalTreeSegments) {
		const collection = Option.getOrNull(segments.collection);
		const instanceSegment =
			collection === null ? null : Option.getOrNull(segments.instance);
		const rows = yield* principalTree({
			principalId: uuidOrNull(segments.principal),
			principalSlug: segments.principal,
			collectionId: uuidOrNull(collection?.segment ?? null),
			collectionSlug: collection?.segment ?? null,
			collectionType: collection?.collectionType ?? null,
			instanceId: uuidOrNull(instanceSegment),
			instanceSlug: instanceSegment,
		});
		return Option.map(
			Option.fromNullishOr(rows[0]),
			(row): ResolvedPrincipalTree => ({
				principalId: PrincipalId(row.principalId),
				collectionId: Option.map(
					Option.fromNullishOr(row.collectionId),
					CollectionId,
				),
				instanceId: Option.map(
					Option.fromNullishOr(row.instanceId),
					InstanceId,
				),
			}),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.principal.resolveTree failed", e.cause),
	),
);

const findPrincipalById = traced("PrincipalRepository.findPrincipalById")(
	function* (id: PrincipalId) {
		yield* Effect.annotateCurrentSpan({ "principal.id": id });
		yield* Effect.logTrace("repo.principal.findPrincipalById", { id });
		return yield* principalById({ id }).pipe(
			Effect.map((r) => Option.fromNullishOr(r[0] ?? null)),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.principal.findPrincipalById failed", e.cause),
	),
);

const findPrincipalByIds = traced("PrincipalRepository.findPrincipalByIds")(
	function* (ids: ReadonlyArray<PrincipalId>) {
		yield* Effect.annotateCurrentSpan({ "principal.count": ids.length });
		yield* Effect.logTrace("repo.principal.findPrincipalByIds", {
			count: ids.length,
		});
		const map = new Map<PrincipalId, PrincipalRow>();
		if (ids.length === 0) {
			return map as ReadonlyMap<PrincipalId, PrincipalRow>;
		}
		const rows = yield* runDbQuery((db) =>
			db
				.select()
				.from(principal)
				.where(
					and(
						inArray(principal.id, ids as Array<PrincipalId>),
						isNull(principal.deletedAt),
					),
				),
		);
		for (const row of rows) {
			map.set(row.id as PrincipalId, row);
		}
		return map as ReadonlyMap<PrincipalId, PrincipalRow>;
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.principal.findPrincipalByIds failed", e.cause),
	),
);

const findPrincipalBySlug = traced("PrincipalRepository.findPrincipalBySlug")(
	function* (slug: Slug) {
		yield* Effect.annotateCurrentSpan({ "principal.slug": slug });
		yield* Effect.logTrace("repo.principal.findPrincipalBySlug", { slug });
		return yield* runDbQuery((db) =>
			db
				.select()
				.from(principal)
				.where(and(eq(principal.slug, slug), isNull(principal.deletedAt)))
				.limit(1),
		).pipe(Effect.map((r) => Option.fromNullishOr(r[0] ?? null)));
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.principal.findPrincipalBySlug failed", e.cause),
	),
);

const findByEmail = traced("PrincipalRepository.findByEmail")(
	function* (email: Email) {
		yield* Effect.logTrace("repo.principal.findByEmail");
		return yield* runDbQuery((db) =>
			db
				.select()
				.from(user)
				.innerJoin(principal, eq(principal.id, user.principalId))
				.where(and(eq(user.email, email), isNull(principal.deletedAt)))
				.limit(1),
		).pipe(
			Effect.map((r) =>
				Option.fromNullishOr(
					r[0] ? { principal: r[0].principal, user: r[0].user } : null,
				),
			),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.principal.findByEmail failed", e.cause),
	),
);

const findUserByUserId = traced("PrincipalRepository.findUserByUserId")(
	function* (id: UserId) {
		yield* Effect.annotateCurrentSpan({ "user.id": id });
		yield* Effect.logTrace("repo.principal.findUserByUserId", { id });
		return yield* runDbQuery((db) =>
			db.select().from(user).where(eq(user.id, id)).limit(1),
		).pipe(
			Effect.map((r) => Option.fromNullishOr(r[0] as UserRow | undefined)),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.principal.findUserByUserId failed", e.cause),
	),
);

const updateProperties = traced("PrincipalRepository.updateProperties")(
	function* (id: PrincipalId, changes: PrincipalPropertyChanges) {
		yield* Effect.annotateCurrentSpan({ "principal.id": id });
		yield* Effect.logTrace("repo.principal.updateProperties", { id });
		const setValues: Record<string, unknown> = {
			clientProperties: changes.clientProperties,
			updatedAt: sql`now()`,
		};
		if (changes.displayName !== undefined) {
			setValues.displayName = changes.displayName;
		}
		if (changes.slug !== undefined) {
			setValues.slug = changes.slug;
		}
		return yield* runDbQuery((db) =>
			db
				.update(principal)
				.set(setValues)
				.where(and(eq(principal.id, id), isNull(principal.deletedAt)))
				.returning(),
		).pipe(
			Effect.flatMap((rows) => {
				const row = rows[0];
				if (!row) {
					return Effect.fail(
						new DatabaseError({
							cause: new Error(
								`Principal not found for property update: ${id}`,
							),
						}),
					);
				}
				return Effect.succeed(row);
			}),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.principal.updateProperties failed", e.cause),
	),
);

const listAll = traced("PrincipalRepository.listAll")(
	function* () {
		yield* Effect.logTrace("repo.principal.listAll");
		return yield* runDbQuery((db) =>
			db
				.select()
				.from(principal)
				.innerJoin(user, eq(user.principalId, principal.id))
				.where(isNull(principal.deletedAt)),
		).pipe(
			Effect.map((rows) =>
				rows.map((r) => ({ principal: r.principal, user: r.user })),
			),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.principal.listAll failed", e.cause),
	),
);

const searchByDisplayName = traced("PrincipalRepository.searchByDisplayName")(
	function* (query: string, limit: number) {
		yield* Effect.annotateCurrentSpan({ "search.query_len": query.length });
		yield* Effect.logTrace("repo.principal.searchByDisplayName", { query });
		const pattern = `%${query}%`;
		return yield* runDbQuery((db) =>
			db
				.select()
				.from(principal)
				.innerJoin(user, eq(user.principalId, principal.id))
				.where(
					and(
						isNull(principal.deletedAt),
						or(
							ilike(principal.displayName, pattern),
							ilike(user.email, pattern),
						),
					),
				)
				.limit(limit),
		).pipe(
			Effect.map((rows) =>
				rows.map((r) => ({ principal: r.principal, user: r.user })),
			),
		);
	},
	Effect.tapError((e: DatabaseError) =>
		Effect.logWarning("repo.principal.searchByDisplayName failed", e.cause),
	),
);

export const PrincipalRepositoryLive = Layer.effect(
	PrincipalRepository,
	Effect.gen(function* () {
		const dc = yield* DatabaseClient;
		const run = <A, E>(
			e: Effect.Effect<A, E, DatabaseClient>,
		): Effect.Effect<A, E> => Effect.provideService(e, DatabaseClient, dc);
		return {
			findById: (...args: Parameters<typeof findById>) =>
				run(findById(...args)),
			resolveTree: (...args: Parameters<typeof resolveTree>) =>
				run(resolveTree(...args)),
			findPrincipalById: (...args: Parameters<typeof findPrincipalById>) =>
				run(findPrincipalById(...args)),
			findPrincipalByIds: (...args: Parameters<typeof findPrincipalByIds>) =>
				run(findPrincipalByIds(...args)),
			findBySlug: (...args: Parameters<typeof findBySlug>) =>
				run(findBySlug(...args)),
			findPrincipalBySlug: (...args: Parameters<typeof findPrincipalBySlug>) =>
				run(findPrincipalBySlug(...args)),
			findByEmail: (...args: Parameters<typeof findByEmail>) =>
				run(findByEmail(...args)),
			findUserByUserId: (...args: Parameters<typeof findUserByUserId>) =>
				run(findUserByUserId(...args)),
			updateProperties: (...args: Parameters<typeof updateProperties>) =>
				run(updateProperties(...args)),
			listAll: (...args: Parameters<typeof listAll>) => run(listAll(...args)),
			searchByDisplayName: (...args: Parameters<typeof searchByDisplayName>) =>
				run(searchByDisplayName(...args)),
		};
	}),
);
