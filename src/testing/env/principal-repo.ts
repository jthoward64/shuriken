// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import {
	CollectionId,
	InstanceId,
	isUuid,
	PrincipalId,
} from "#src/domain/ids.ts";
import type {
	PrincipalPropertyChanges,
	PrincipalRepositoryShape,
	PrincipalRow,
	PrincipalTreeSegments,
	PrincipalWithUser,
	ResolvedPrincipalTree,
} from "#src/services/principal/repository.ts";
import {
	findLivePrincipalBySlug,
	findUserRowByEmail,
	livePrincipalsWithUsers,
	withPrincipal,
	withUser,
} from "./rows.ts";
import { allPrincipals, type TestStores } from "./stores.ts";

// A segment's id match, else its slug match
const byIdOrSlug = <A>(
	segment: string,
	byId: (id: string) => A | undefined,
	bySlug: () => A | undefined,
): A | undefined => (isUuid(segment) ? byId(segment) : undefined) ?? bySlug();

const live = <A extends { readonly deletedAt: unknown }>(
	row: A | undefined,
): A | undefined => (row?.deletedAt === null ? row : undefined);

const resolveTree = (
	stores: TestStores,
	segments: PrincipalTreeSegments,
): Option.Option<ResolvedPrincipalTree> => {
	const principal = byIdOrSlug(
		segments.principal,
		(id) => live(allPrincipals(stores).find((p) => p.id === id)),
		() => findLivePrincipalBySlug(stores, segments.principal),
	);
	if (principal === undefined) {
		return Option.none();
	}
	const collections = [...stores.collections.values()];
	const collection = Option.flatMap(segments.collection, (wanted) =>
		Option.fromNullishOr(
			byIdOrSlug(
				wanted.segment,
				(id) =>
					collections.find(
						(c) =>
							c.id === id &&
							c.deletedAt === null &&
							c.ownerPrincipalId === principal.id,
					),
				() =>
					collections.find(
						(c) =>
							c.slug === wanted.segment &&
							c.deletedAt === null &&
							c.ownerPrincipalId === principal.id &&
							c.collectionType === wanted.collectionType,
					),
			),
		),
	);
	const instances = [...stores.instances.values()];
	const instance = Option.flatMap(collection, (c) =>
		Option.flatMap(segments.instance, (segment) =>
			Option.fromNullishOr(
				byIdOrSlug(
					segment,
					(id) =>
						instances.find(
							(i) =>
								i.id === id && i.deletedAt === null && i.collectionId === c.id,
						),
					() =>
						instances.find(
							(i) =>
								i.slug === segment &&
								i.deletedAt === null &&
								i.collectionId === c.id,
						),
				),
			),
		),
	);
	return Option.some({
		principalId: PrincipalId(principal.id),
		collectionId: Option.map(collection, (c) => CollectionId(c.id)),
		instanceId: Option.map(instance, (i) => InstanceId(i.id)),
	});
};

// ---------------------------------------------------------------------------
// In-memory PrincipalRepository
// ---------------------------------------------------------------------------

// Case-insensitive substring match on display name (falling back to slug) or email
const matchesQuery = (row: PrincipalWithUser, lowerQuery: string): boolean =>
	(row.principal.displayName ?? row.principal.slug)
		.toLowerCase()
		.includes(lowerQuery) || row.user.email.toLowerCase().includes(lowerQuery);

export const makePrincipalRepo = (
	stores: TestStores,
): PrincipalRepositoryShape => ({
	findById: (id) => Effect.succeed(withUser(stores, stores.principals.get(id))),

	findBySlug: (slug) =>
		Effect.succeed(withUser(stores, findLivePrincipalBySlug(stores, slug))),

	findByEmail: (email) =>
		Effect.succeed(withPrincipal(stores, findUserRowByEmail(stores, email))),

	resolveTree: (segments) => Effect.sync(() => resolveTree(stores, segments)),

	findPrincipalById: (id) =>
		Effect.succeed(Option.fromNullishOr(stores.principals.get(id))),

	findPrincipalByIds: (ids) =>
		Effect.sync(() => {
			const map = new Map<PrincipalId, PrincipalRow>();
			for (const id of ids) {
				const row = stores.principals.get(id);
				if (row !== undefined && row.deletedAt === null) {
					map.set(id, row);
				}
			}
			return map;
		}),

	findPrincipalBySlug: (slug) =>
		Effect.succeed(Option.fromNullishOr(findLivePrincipalBySlug(stores, slug))),

	findUserByUserId: (id) =>
		Effect.succeed(Option.fromNullishOr(stores.users.get(id))),

	updateProperties: (id, changes: PrincipalPropertyChanges) =>
		Effect.sync(() => {
			const row = stores.principals.get(id);
			if (!row || row.deletedAt !== null) {
				throw new Error(`Principal not found for property update: ${id}`);
			}
			const updated: PrincipalRow = {
				...row,
				clientProperties: changes.clientProperties,
				...(changes.displayName !== undefined
					? { displayName: changes.displayName }
					: {}),
				updatedAt: Temporal.Now.instant(),
			};
			stores.principals.set(id, updated);
			return updated;
		}),

	listAll: () => Effect.sync(() => livePrincipalsWithUsers(stores)),

	searchByDisplayName: (query, limit) =>
		Effect.sync(() =>
			livePrincipalsWithUsers(stores)
				.filter((row) => matchesQuery(row, query.toLowerCase()))
				.slice(0, limit),
		),
});
