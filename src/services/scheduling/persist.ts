// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Writing scheduling results back to storage
// ---------------------------------------------------------------------------

import { Effect, Option } from "effect";
import { makeEtag } from "#src/data/etag.ts";
import { encodeICalendar } from "#src/data/icalendar/codec.ts";
import type { IrComponent, IrDocument } from "#src/data/ir.ts";
import { DatabaseClient } from "#src/db/client.ts";
import { withTransaction } from "#src/db/transaction.ts";
import { CollectionId, EntityId, InstanceId } from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { ETag } from "#src/domain/types/strings.ts";
import { traced } from "#src/observability/traced.ts";
import type { InstanceRow } from "#src/services/instance/repository.ts";
import type { SchedulingDeps } from "./deps.ts";
import { applyScheduleStatus } from "./sor-patch.ts";

/** Swap an entity's whole component tree; the caller supplies the transaction */
const replaceTree = traced("SchedulingService.replaceTree")(function* (
	deps: SchedulingDeps,
	entityId: EntityId,
	root: IrComponent,
) {
	yield* deps.componentRepo.deleteByEntity(entityId);
	yield* deps.componentRepo.insertTree(entityId, root);
});

/** One SCHEDULE-STATUS to record on the ATTENDEE or ORGANIZER with this cal-address */
export interface ScheduleStatusPatch {
	readonly property: "ATTENDEE" | "ORGANIZER";
	readonly calAddress: string;
	readonly status: string;
}

/**
 * Record SCHEDULE-STATUS values on a stored object in one locked write (RFC 6638
 * §3.2.9, §7.3). Patches naming a property the object no longer has are
 * skipped, as is the whole write when the object or its instance is gone. The
 * Schedule-Tag stays (§3.2.10); the ETag follows the content.
 */
export const patchScheduleStatuses = traced(
	"SchedulingService.patchScheduleStatuses",
)(function* (
	deps: SchedulingDeps,
	entityId: EntityId,
	patches: ReadonlyArray<ScheduleStatusPatch>,
) {
	if (patches.length === 0) {
		return;
	}
	yield* withTransaction(
		Effect.gen(function* () {
			yield* deps.repo.lockSchedulingObject(entityId);
			const instanceOpt = yield* deps.repo.findLiveInstanceByEntity(entityId);
			const treeOpt = yield* deps.componentRepo.loadTree(entityId, "icalendar");
			if (Option.isNone(instanceOpt) || Option.isNone(treeOpt)) {
				return;
			}
			const patched = patches.reduce(
				(root, p) =>
					Option.getOrElse(
						applyScheduleStatus(root, p.property, p.calAddress, p.status),
						() => root,
					),
				treeOpt.value,
			);
			if (patched !== treeOpt.value) {
				yield* updateExistingSor(deps, instanceOpt.value, patched);
			}
		}),
	).pipe(Effect.provideService(DatabaseClient, deps.db));
});

/** Where an iTIP document is being filed, and under which Schedule-Tag */
export interface ItipPlacement {
	readonly collectionId: CollectionId;
	readonly itipDoc: IrDocument;
	readonly uid: string;
	readonly scheduleTag?: string;
}

/** Write one iTIP document into a collection as a new instance */
export const persistItipToCollection = traced(
	"SchedulingService.persistItipToCollection",
)(function* (deps: SchedulingDeps, placement: ItipPlacement) {
	const canonical = yield* encodeICalendar(placement.itipDoc);
	const etag = ETag(yield* makeEtag(canonical));
	const entityRow = yield* deps.entityRepo.insert({
		entityType: "icalendar",
		logicalUid: placement.uid,
	});
	yield* deps.componentRepo.insertTree(
		EntityId(entityRow.id),
		placement.itipDoc.root,
	);
	yield* deps.instanceSvc.put({
		collectionId: placement.collectionId,
		entityId: EntityId(entityRow.id),
		contentType: "text/calendar",
		etag,
		slug: Slug(`${placement.uid}-${crypto.randomUUID()}.ics`),
		scheduleTag: placement.scheduleTag,
		contentLength: new TextEncoder().encode(canonical).byteLength,
	});
});

/**
 * Replace an existing SOR's component tree in place. Recomputes the ETag
 * (content changed) and, when `scheduleTag` is given, updates the Schedule-Tag;
 * omit it to keep the tag stable (RFC 6638 §3.2.10).
 */
export const updateExistingSor = traced("SchedulingService.updateExistingSor")(
	function* (
		deps: SchedulingDeps,
		instance: InstanceRow,
		newRoot: IrComponent,
		scheduleTag?: string,
	) {
		const entityId = EntityId(instance.entityId);
		const canonical = yield* encodeICalendar({
			kind: "icalendar",
			root: newRoot,
		});
		const etag = ETag(yield* makeEtag(canonical));
		yield* withTransaction(replaceTree(deps, entityId, newRoot)).pipe(
			Effect.provideService(DatabaseClient, deps.db),
		);
		yield* deps.instanceSvc.put(
			{
				collectionId: CollectionId(instance.collectionId),
				entityId,
				contentType: "text/calendar",
				etag,
				slug: Slug(instance.slug),
				contentLength: new TextEncoder().encode(canonical).byteLength,
			},
			InstanceId(instance.id),
		);
		if (scheduleTag !== undefined) {
			yield* deps.repo.updateScheduleTag(InstanceId(instance.id), scheduleTag);
		}
	},
);
