// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Option } from "effect";
import { AppConfigService } from "#src/config.ts";
import { forbidden } from "#src/domain/errors.ts";
import { CollectionId } from "#src/domain/ids.ts";
import { traced } from "#src/observability/traced.ts";
import { ExternalCalendarRepository } from "#src/services/external-calendar/repository.ts";
import {
	isAutoManagedCollection,
	isScheduleDefaultCalendar,
} from "./read-only-guard.ts";
import type { CollectionRow } from "./repository.ts";
import { CollectionService } from "./service.ts";

/** Drop a subscribed collection's claim; the last claim on a feed soft-deletes it so the scheduler stops polling, otherwise its interval is recomputed */
const releaseExternalClaim = traced("collection.releaseExternalClaim")(
	function* (collectionId: CollectionId) {
		const extRepo = yield* ExternalCalendarRepository;
		const claimOpt = yield* extRepo.findClaimByCollection(collectionId);
		if (Option.isNone(claimOpt)) {
			return;
		}
		const claim = claimOpt.value;
		yield* extRepo.deleteClaim(claim.id);
		const remaining = yield* extRepo.countClaimsForExternal(
			claim.externalCalendarId,
		);
		yield* remaining === 0
			? extRepo.softDelete(claim.externalCalendarId)
			: extRepo.recomputeSyncInterval(claim.externalCalendarId);
	},
);

/**
 * Remove a collection the caller is already authorized to unbind: refused for
 * the scheduling Inbox and Outbox (RFC 6638), a server-managed collection and
 * the schedule-default-calendar (RFC 6638 §4.3). Its members stay with it in
 * the trash, so a restore brings them back; without trash it is purged now.
 */
export const removeCollection = traced("collection.remove")(function* (
	collection: CollectionRow,
) {
	const id = CollectionId(collection.id);
	if (
		collection.collectionType === "inbox" ||
		collection.collectionType === "outbox"
	) {
		return yield* forbidden();
	}
	if (yield* isAutoManagedCollection(id)) {
		return yield* forbidden(
			"DAV:need-privileges",
			"collection is server-managed and cannot be deleted",
		);
	}
	if (yield* isScheduleDefaultCalendar(collection)) {
		return yield* forbidden("CALDAV:default-calendar-needed");
	}
	// Before the delete: claim.collection_id is ON DELETE CASCADE
	yield* releaseExternalClaim(id);
	const config = yield* AppConfigService;
	const collections = yield* CollectionService;
	yield* config.trash.retentionDays === 0
		? collections.hardDelete(id)
		: collections.delete(id);
});
