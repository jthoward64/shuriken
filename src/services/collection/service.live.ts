// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer } from "effect";
import { DatabaseClient } from "#src/db/client.ts";
import { withTransaction } from "#src/db/transaction.ts";
import { noneOrConflict, someOrNotFound } from "#src/domain/errors.ts";
import type { CollectionId, PrincipalId } from "#src/domain/ids.ts";
import type { Slug } from "#src/domain/types/path.ts";
import { traced } from "#src/observability/traced.ts";
import {
	AclRepository,
	type AclRepositoryShape,
} from "#src/services/acl/repository.ts";
import {
	type CollectionPropertyChanges,
	CollectionRepository,
	type CollectionRepositoryShape,
	type CollectionType,
	type NewCollection,
} from "./repository.ts";
import { CollectionService } from "./service.ts";

// ---------------------------------------------------------------------------
// CollectionService — live implementation
// ---------------------------------------------------------------------------

/** Inserts a collection and grants its owner the protected DAV:all ACE. */
const insertOwnedCollection = traced("CollectionService.insertOwned")(
	function* (
		repo: CollectionRepositoryShape,
		aclRepo: AclRepositoryShape,
		input: NewCollection,
	) {
		const collection = yield* repo.insert(input);
		yield* aclRepo.grantAce({
			resourceType: "collection",
			resourceId: collection.id,
			principalType: "principal",
			principalId: input.ownerPrincipalId,
			privilege: "DAV:all",
			grantDeny: "grant",
			protected: true,
			ordinal: 0,
		});
		return collection;
	},
);

export const CollectionServiceLive = Layer.effect(
	CollectionService,
	Effect.gen(function* () {
		const repo = yield* CollectionRepository;
		const aclRepo = yield* AclRepository;
		const db = yield* DatabaseClient;

		return {
			findById: traced("CollectionService.findById")(function* (
				id: CollectionId,
			) {
				yield* Effect.annotateCurrentSpan({ "collection.id": id });
				yield* Effect.logTrace("collection.findById", { id });
				const result = yield* repo
					.findById(id)
					.pipe(Effect.flatMap(someOrNotFound(`Collection not found: ${id}`)));
				yield* Effect.logTrace("collection.findById result", {
					collectionId: result.id,
					type: result.collectionType,
				});
				return result;
			}),

			findBySlug: traced("CollectionService.findBySlug")(function* (
				ownerPrincipalId: PrincipalId,
				collectionType: CollectionType,
				slug: Slug,
			) {
				yield* Effect.annotateCurrentSpan({
					"collection.owner": ownerPrincipalId,
					"collection.type": collectionType,
					"collection.slug": slug,
				});
				yield* Effect.logTrace("collection.findBySlug", {
					ownerPrincipalId,
					collectionType,
					slug,
				});
				const result = yield* repo
					.findBySlug(ownerPrincipalId, collectionType, slug)
					.pipe(
						Effect.flatMap(someOrNotFound(`Collection not found: ${slug}`)),
					);
				yield* Effect.logTrace("collection.findBySlug result", {
					collectionId: result.id,
				});
				return result;
			}),

			listByOwner: traced("CollectionService.listByOwner")(function* (
				ownerPrincipalId: PrincipalId,
			) {
				yield* Effect.annotateCurrentSpan({
					"collection.owner": ownerPrincipalId,
				});
				yield* Effect.logTrace("collection.listByOwner", { ownerPrincipalId });
				const results = yield* repo.listByOwner(ownerPrincipalId);
				yield* Effect.logTrace("collection.listByOwner result", {
					count: results.length,
				});
				return results;
			}),

			create: traced("CollectionService.create")(function* (
				input: NewCollection,
			) {
				yield* Effect.annotateCurrentSpan({
					"collection.owner": input.ownerPrincipalId,
					"collection.type": input.collectionType,
					"collection.slug": input.slug,
				});
				yield* Effect.logTrace("collection.create", {
					ownerPrincipalId: input.ownerPrincipalId,
					slug: input.slug,
					collectionType: input.collectionType,
				});
				yield* repo
					.findBySlug(input.ownerPrincipalId, input.collectionType, input.slug)
					.pipe(
						Effect.flatMap(
							noneOrConflict(
								undefined,
								`Collection already exists: ${input.slug}`,
							),
						),
					);
				const collection = yield* withTransaction(
					insertOwnedCollection(repo, aclRepo, input),
				).pipe(Effect.provideService(DatabaseClient, db));
				yield* Effect.logDebug("collection.create: created", {
					collectionId: collection.id,
					type: collection.collectionType,
				});
				return collection;
			}),

			delete: traced("CollectionService.delete")(function* (id: CollectionId) {
				yield* Effect.annotateCurrentSpan({ "collection.id": id });
				yield* Effect.logTrace("collection.delete", { id });
				const result = yield* repo.findById(id).pipe(
					Effect.flatMap(someOrNotFound(`Collection not found: ${id}`)),
					Effect.flatMap(() => repo.softDelete(id)),
				);
				yield* Effect.logDebug("collection.delete: deleted", { id });
				return result;
			}),

			hardDelete: traced("CollectionService.hardDelete")(function* (
				id: CollectionId,
			) {
				yield* Effect.annotateCurrentSpan({ "collection.id": id });
				yield* Effect.logTrace("collection.hardDelete", { id });
				yield* repo.findById(id).pipe(
					Effect.flatMap(someOrNotFound(`Collection not found: ${id}`)),
					Effect.flatMap(() => repo.hardDelete(id)),
				);
				yield* Effect.logDebug("collection.hardDelete: purged", { id });
			}),

			updateProperties: traced("CollectionService.updateProperties")(function* (
				id: CollectionId,
				changes: CollectionPropertyChanges,
			) {
				yield* Effect.annotateCurrentSpan({ "collection.id": id });
				yield* Effect.logTrace("collection.updateProperties", { id });
				return yield* repo.updateProperties(id, changes);
			}),
		};
	}),
);
