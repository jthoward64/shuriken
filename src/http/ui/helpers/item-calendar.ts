// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Effect, Option } from "effect";
import type { IrDeadProperties } from "#src/data/ir.ts";
import { resolveCalendarColor, toCssHex } from "#src/domain/calendar-color.ts";
import type { DatabaseError } from "#src/domain/errors.ts";
import type { CollectionId } from "#src/domain/ids.ts";
import type { ItemCalendar } from "#src/http/ui/view/pages/calendar/event-detail.tsx";
import { CollectionRepository } from "#src/services/collection/repository.ts";

/** The name and colour of the calendar holding an item, for its detail header */
export const itemCalendarOf = (
	collectionId: CollectionId,
): Effect.Effect<ItemCalendar, DatabaseError, CollectionRepository> =>
	Effect.gen(function* () {
		const collections = yield* CollectionRepository;
		const row = Option.getOrUndefined(
			yield* collections.findById(collectionId),
		);
		return {
			name: row?.displayName || row?.slug || "Calendar",
			color: toCssHex(
				resolveCalendarColor(
					(row?.clientProperties ?? null) as IrDeadProperties | null,
					collectionId,
				),
			),
		};
	});
