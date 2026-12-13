// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer, Option, Redacted } from "effect";
import { DatabaseClient } from "#src/db/client.ts";
import { withTransaction } from "#src/db/transaction.ts";
import {
	conflict,
	noneOrConflict,
	someOrNotFound,
} from "#src/domain/errors.ts";
import type { PrincipalId, UserId } from "#src/domain/ids.ts";
import type { Slug } from "#src/domain/types/path.ts";
import { traced } from "#src/observability/traced.ts";
import {
	CryptoService,
	type CryptoServiceShape,
} from "#src/platform/crypto.ts";
import { AclRepository } from "#src/services/acl/repository.ts";
import { UserRepository, type UserRepositoryShape } from "./repository.ts";
import {
	type NewCredential,
	type NewUser,
	type UpdateUser,
	UserService,
} from "./service.ts";

// ---------------------------------------------------------------------------
// UserService — live implementation
// ---------------------------------------------------------------------------

const hashCredential = (
	crypto: CryptoServiceShape,
	cred: NewCredential,
): Effect.Effect<
	{
		authSource: string;
		authId: string;
		authCredential: Option.Option<Redacted.Redacted<string>>;
	},
	import("#src/domain/errors.ts").InternalError
> => {
	if (cred.source === "local") {
		return crypto.hashPassword(cred.password).pipe(
			Effect.map((hash) => ({
				authSource: "local",
				authId: cred.authId,
				authCredential: Option.some(hash),
			})),
		);
	}
	return Effect.succeed({
		authSource: "proxy",
		authId: cred.authId,
		authCredential: Option.some(Redacted.make(cred.authId)),
	});
};

/** A credential ready to store: the source, its id and the hashed secret. */
interface HashedCredential {
	readonly authSource: string;
	readonly authId: string;
	readonly authCredential: Option.Option<Redacted.Redacted<string>>;
}

/** Swaps a user's credential for one source in a single transaction. */
const replaceCredential = traced("UserService.replaceCredential")(function* (
	repo: UserRepositoryShape,
	userId: UserId,
	hashed: HashedCredential,
) {
	yield* repo.deleteCredential(userId, hashed.authSource, hashed.authId);
	yield* repo.insertCredential({ userId, ...hashed });
});

export const UserServiceLive = Layer.effect(
	UserService,
	Effect.gen(function* () {
		const repo = yield* UserRepository;
		const crypto = yield* CryptoService;
		const aclRepo = yield* AclRepository;
		const db = yield* DatabaseClient;

		return {
			list: traced("UserService.list")(function* () {
				yield* Effect.logTrace("user.list");
				const results = yield* repo.list();
				yield* Effect.logTrace("user.list result", { count: results.length });
				return results;
			}),

			findBySlug: traced("UserService.findBySlug")(function* (slug: Slug) {
				yield* Effect.annotateCurrentSpan({ "user.slug": slug });
				yield* Effect.logTrace("user.findBySlug", { slug });
				const result = yield* repo
					.findBySlug(slug)
					.pipe(Effect.flatMap(someOrNotFound(`User not found: ${slug}`)));
				yield* Effect.logTrace("user.findBySlug result", {
					userId: result.user.id,
				});
				return result;
			}),

			findById: traced("UserService.findById")(function* (id: UserId) {
				yield* Effect.annotateCurrentSpan({ "user.id": id });
				yield* Effect.logTrace("user.findById", { id });
				const result = yield* repo
					.findById(id)
					.pipe(Effect.flatMap(someOrNotFound(`User not found: ${id}`)));
				yield* Effect.logTrace("user.findById result", {
					userId: result.user.id,
				});
				return result;
			}),

			create: traced("UserService.create")(function* (input: NewUser) {
				yield* Effect.annotateCurrentSpan({ "user.slug": input.slug });
				yield* Effect.logTrace("user.create", {
					slug: input.slug,
					email: input.email,
				});
				const credentials: Array<{
					authSource: string;
					authId: string;
					authCredential: Option.Option<Redacted.Redacted<string>>;
				}> = [];
				for (const cred of input.credentials ?? []) {
					credentials.push(yield* hashCredential(crypto, cred));
				}
				const result = yield* repo.create({ ...input, credentials });
				yield* aclRepo.grantAce({
					resourceType: "principal",
					resourceId: result.principal.id,
					principalType: "principal",
					principalId: result.principal.id as PrincipalId,
					privilege: "DAV:all",
					grantDeny: "grant",
					protected: true,
					ordinal: 0,
				});
				yield* Effect.logDebug("user.create: created", {
					userId: result.user.id,
					slug: input.slug,
				});
				return result;
			}),

			update: traced("UserService.update")(function* (
				id: UserId,
				input: UpdateUser,
			) {
				yield* Effect.annotateCurrentSpan({ "user.id": id });
				yield* Effect.logTrace("user.update", { id });
				yield* repo
					.findById(id)
					.pipe(Effect.flatMap(someOrNotFound(`User not found: ${id}`)));

				if (input.email !== undefined) {
					const existing = yield* repo.findByEmail(input.email);
					if (Option.isSome(existing) && existing.value.user.id !== id) {
						return yield* conflict(
							undefined,
							`Email already in use: ${input.email}`,
						);
					}
				}

				const result = yield* repo.update(id, input);
				yield* Effect.logTrace("user.update done", { id });
				return result;
			}),

			addCredential: traced("UserService.addCredential")(function* (
				userId: UserId,
				credential: NewCredential,
			) {
				yield* Effect.annotateCurrentSpan({
					"user.id": userId,
					"credential.source": credential.source,
				});
				yield* Effect.logTrace("user.addCredential", {
					userId,
					source: credential.source,
				});
				yield* repo
					.findById(userId)
					.pipe(Effect.flatMap(someOrNotFound(`User not found: ${userId}`)));

				yield* repo
					.findCredential(credential.source, credential.authId)
					.pipe(
						Effect.flatMap(
							noneOrConflict(
								undefined,
								`Credential already exists: ${credential.source}/${credential.authId}`,
							),
						),
					);

				const hashed = yield* hashCredential(crypto, credential);
				yield* repo.insertCredential({ userId, ...hashed });
				yield* Effect.logTrace("user.addCredential done", { userId });
			}),

			removeCredential: traced("UserService.removeCredential")(function* (
				userId: UserId,
				authSource: string,
				authId: string,
			) {
				yield* Effect.annotateCurrentSpan({
					"user.id": userId,
					"credential.source": authSource,
				});
				yield* Effect.logTrace("user.removeCredential", { userId, authSource });
				yield* repo
					.findById(userId)
					.pipe(Effect.flatMap(someOrNotFound(`User not found: ${userId}`)));
				yield* repo.deleteCredential(userId, authSource, authId);
				yield* Effect.logTrace("user.removeCredential done", { userId });
			}),

			delete: traced("UserService.delete")(function* (id: UserId) {
				yield* Effect.annotateCurrentSpan({ "user.id": id });
				yield* Effect.logTrace("user.delete", { id });
				yield* repo
					.findById(id)
					.pipe(Effect.flatMap(someOrNotFound(`User not found: ${id}`)));
				yield* repo.softDelete(id);
				yield* Effect.logDebug("user.delete: deleted", { id });
			}),

			listAuthSources: traced("UserService.listAuthSources")(function* (
				userId: UserId,
			) {
				yield* Effect.annotateCurrentSpan({ "user.id": userId });
				yield* Effect.logTrace("user.listAuthSources", { userId });
				return yield* repo.listAuthSources(userId);
			}),

			setCredential: traced("UserService.setCredential")(function* (
				userId: UserId,
				credential: NewCredential,
			) {
				yield* Effect.annotateCurrentSpan({
					"user.id": userId,
					"credential.source": credential.source,
				});
				yield* Effect.logTrace("user.setCredential", {
					userId,
					source: credential.source,
				});
				yield* repo
					.findById(userId)
					.pipe(Effect.flatMap(someOrNotFound(`User not found: ${userId}`)));
				// Delete any existing credential for this source+authId, then insert fresh
				const hashed = yield* hashCredential(crypto, credential);
				yield* withTransaction(replaceCredential(repo, userId, hashed)).pipe(
					Effect.provideService(DatabaseClient, db),
				);
				yield* Effect.logTrace("user.setCredential done", { userId });
			}),
		};
	}),
);
