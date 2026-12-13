// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, eq, inArray, notExists } from "drizzle-orm";
import { Effect } from "effect";
import type { DatabaseClient } from "#src/db/client.ts";
import { davEntity, davInstance } from "#src/db/drizzle/schema/index.ts";
import { runDbQuery } from "#src/db/query.ts";
import type { DatabaseError } from "#src/domain/errors.ts";
import type { UuidString } from "#src/domain/ids.ts";

/**
 * Deletes those of `entityIds` that no instance uses any more, cascading to
 * their component trees and index rows. Must run as a statement after the
 * instance deletes: a single statement still sees the rows it removes.
 */
export const deleteUnreferencedEntities = (
	entityIds: ReadonlyArray<UuidString>,
): Effect.Effect<void, DatabaseError, DatabaseClient> =>
	entityIds.length === 0
		? Effect.void
		: runDbQuery((db) =>
				db
					.delete(davEntity)
					.where(
						and(
							inArray(davEntity.id, [...entityIds]),
							notExists(
								db
									.select({ id: davInstance.id })
									.from(davInstance)
									.where(eq(davInstance.entityId, davEntity.id)),
							),
						),
					),
			).pipe(Effect.asVoid);
