// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect } from "effect";
import type { DatabaseError, DavError } from "#src/domain/errors.ts";
import { InstanceId, type PrincipalId } from "#src/domain/ids.ts";
import type { AuthenticatedPrincipal } from "#src/domain/types/dav.ts";
import { SHARED_READ_PRIVILEGES } from "#src/services/acl/read-privileges.ts";
import { AclRepository } from "#src/services/acl/repository.ts";
import { AclService } from "#src/services/acl/service.ts";
import {
	InstanceRepository,
	type InstanceRow,
} from "#src/services/instance/repository.ts";
import { type EventAccess, eventAccessOf } from "./collect-events.ts";

// ---------------------------------------------------------------------------
// Individually-shared event instances — events granted directly to a
// principal (or one of their groups) without sharing the whole calendar. The
// calendar sidebar surfaces these as a synthetic "Shared events" pseudo-
// calendar (id "shared-events", not backed by any dav_collection row).
//
// `InstanceRepository.listSharedWithPrincipals` only excludes instances whose
// parent collection the caller *owns* — it doesn't know about collections
// shared as a whole, so callers must additionally exclude any instance whose
// `collectionId` is already covered by an owned/shared collection (otherwise
// the event would double-appear: once via its calendar's normal feed, once
// via this synthetic one).
// ---------------------------------------------------------------------------

/** Individually-shared VEVENT instances not already covered by an
 * owned/shared collection. No component-tree load — cheap enough to use for
 * an unscoped "does the synthetic calendar exist at all" check. */
export const findUncoveredSharedInstances = (
	principal: AuthenticatedPrincipal,
	coveredCollectionIds: ReadonlySet<string>,
): Effect.Effect<
	ReadonlyArray<InstanceRow>,
	DatabaseError,
	AclRepository | InstanceRepository
> =>
	Effect.gen(function* () {
		const aclRepo = yield* AclRepository;
		const instRepo = yield* InstanceRepository;

		const groupIds = yield* aclRepo.getGroupPrincipalIds(principal.principalId);
		const principalSet: ReadonlyArray<PrincipalId> = [
			principal.principalId,
			...groupIds,
		];

		const shared = yield* instRepo.listSharedWithPrincipals(
			principalSet,
			SHARED_READ_PRIVILEGES,
		);
		return shared.filter((i) => !coveredCollectionIds.has(i.collectionId));
	});

const NO_ACCESS: EventAccess = { readable: false, writable: false };

/** The caller's access to each individually shared instance, since each is shared on its own rather than through a calendar */
export const sharedInstanceAccess = (
	principalId: PrincipalId,
	instances: ReadonlyArray<InstanceRow>,
): Effect.Effect<
	(instanceId: string) => EventAccess,
	DavError | DatabaseError,
	AclService
> =>
	Effect.gen(function* () {
		const acl = yield* AclService;
		const entries = yield* Effect.forEach(
			instances,
			(i) =>
				acl
					.currentUserPrivileges(principalId, InstanceId(i.id), "instance")
					.pipe(Effect.map((privs) => [i.id, eventAccessOf(privs)] as const)),
			{ concurrency: "unbounded" },
		);
		const byId = new Map<string, EventAccess>(entries);
		return (instanceId) => byId.get(instanceId) ?? NO_ACCESS;
	});
