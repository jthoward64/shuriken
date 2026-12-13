// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer, Option } from "effect";
import { makeEtag } from "#src/data/etag.ts";
import { encodeICalendar } from "#src/data/icalendar/codec.ts";
import { ensureDtstamp } from "#src/data/icalendar/ensure-dtstamp.ts";
import { extractVtimezones } from "#src/data/icalendar/timezone.ts";
import type { IrDocument } from "#src/data/ir.ts";
import { encodeVCard } from "#src/data/vcard/codec.ts";
import { DatabaseClient } from "#src/db/client.ts";
import type { EntityType } from "#src/db/drizzle/schema/index.ts";
import { withTransaction } from "#src/db/transaction.ts";
import { conflict, forbidden } from "#src/domain/errors.ts";
import { CollectionId, EntityId, InstanceId } from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { ETag } from "#src/domain/types/strings.ts";
import { traced } from "#src/observability/traced.ts";
import { AclService } from "#src/services/acl/index.ts";
import { fireAndForgetBirthdayRegenerate } from "#src/services/birthday/event-hook.ts";
import type { BirthdayService } from "#src/services/birthday/service.ts";
import { CalIndexRepository } from "#src/services/cal-index/index.ts";
import { CollectionService } from "#src/services/collection/index.ts";
import { isReadOnlyCollectionRow } from "#src/services/collection/read-only-guard.ts";
import type {
	CollectionRepository,
	CollectionRow,
} from "#src/services/collection/repository.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { EntityRepository } from "#src/services/entity/index.ts";
import type { ExternalCalendarRepository } from "#src/services/external-calendar/repository.ts";
import { InstanceService } from "#src/services/instance/index.ts";
import type { InstanceRow } from "#src/services/instance/repository.ts";
import { SchedulingService } from "#src/services/scheduling/index.ts";
import { CalTimezoneRepository } from "#src/services/timezone/index.ts";
import {
	type ObjectPut,
	type ObjectPutResult,
	type ObjectRemove,
	ObjectWriter,
} from "./service.ts";
import {
	checkNotSchedulingCollection,
	checkSupportedComponents,
	entityTypeOf,
	isSchedulingObject,
	requireUid,
	validateCalendarObject,
} from "./validate.ts";

type WriterDeps =
	| AclService
	| BirthdayService
	| CalIndexRepository
	| CalTimezoneRepository
	| CollectionRepository
	| CollectionService
	| ComponentRepository
	| DatabaseClient
	| EntityRepository
	| ExternalCalendarRepository
	| InstanceService
	| SchedulingService;

/** A document ready to store, with its canonical encoding's ETag and length */
interface Prepared {
	readonly doc: IrDocument;
	readonly entityType: EntityType;
	readonly contentType: "text/calendar" | "text/vcard";
	readonly uid: string;
	readonly etag: ETag;
	readonly contentLength: number;
	// The server added to what was sent
	readonly amended: boolean;
}

/** Cache the document's VTIMEZONE definitions; RFC 5545 §3.6.5 LAST-MODIFIED conflicts are the repository's */
const cacheVtimezones = traced("ObjectWriter.cacheVtimezones")(function* (
	doc: IrDocument,
) {
	const tzRepo = yield* CalTimezoneRepository;
	const vtimezones = yield* extractVtimezones(doc);
	yield* Effect.forEach(
		vtimezones,
		(tz) =>
			tzRepo.upsert(tz.tzid, tz.vtimezoneData, tz.ianaName, tz.lastModified),
		{ discard: true },
	);
});

/** Normalise, validate and canonically encode `doc`, noting whether it differs from what the caller sent */
const prepare = traced("ObjectWriter.prepare")(function* (
	doc: IrDocument,
	sent: IrDocument,
) {
	const entityType = entityTypeOf(doc);
	const stamped = ensureDtstamp(doc);
	const uid = yield* requireUid(stamped, entityType);
	if (entityType === "icalendar") {
		yield* validateCalendarObject(stamped);
		yield* cacheVtimezones(stamped);
	}
	const canonical =
		entityType === "icalendar"
			? yield* encodeICalendar(stamped)
			: yield* encodeVCard(stamped);
	const prepared: Prepared = {
		doc: stamped,
		entityType,
		contentType: entityType === "icalendar" ? "text/calendar" : "text/vcard",
		uid,
		etag: ETag(yield* makeEtag(canonical)),
		contentLength: new TextEncoder().encode(canonical).byteLength,
		amended: stamped !== sent,
	};
	return prepared;
});

/** Refuse a write the collection cannot take: a scheduling Inbox/Outbox, a server-managed or subscribed collection, or a component type it does not support */
const checkCollectionAccepts = traced("ObjectWriter.checkCollectionAccepts")(
	function* (collection: CollectionRow, prepared: Prepared) {
		yield* checkNotSchedulingCollection(collection);
		if (yield* isReadOnlyCollectionRow(collection)) {
			return yield* forbidden("DAV:need-privileges");
		}
		if (prepared.entityType === "icalendar") {
			yield* checkSupportedComponents(collection, prepared.doc);
		}
	},
);

const uidConflict = (entityType: EntityType) =>
	conflict(
		entityType === "icalendar"
			? "CALDAV:no-uid-conflict"
			: "CARDDAV:no-uid-conflict",
	);

/** UID uniqueness for a new resource: within the collection (RFC 4791 §5.3.2, RFC 6352 §5.1), and across the principal's calendars for a scheduling object (RFC 6638 §3.2.4.1) */
const checkNewUid = traced("ObjectWriter.checkNewUid")(function* (
	input: ObjectPut,
	collectionId: CollectionId,
	prepared: Prepared,
) {
	const entityRepo = yield* EntityRepository;
	if (yield* entityRepo.existsByUid(collectionId, prepared.uid)) {
		return yield* uidConflict(prepared.entityType);
	}
	if (
		prepared.entityType === "icalendar" &&
		isSchedulingObject(prepared.doc) &&
		(yield* entityRepo.existsByUidForPrincipal(
			input.actingPrincipalId,
			prepared.uid,
		))
	) {
		return yield* conflict("CALDAV:unique-scheduling-object-resource");
	}
});

/** UID uniqueness on replace: a changed UID must not collide with another resource in the collection */
const checkReplacedUid = traced("ObjectWriter.checkReplacedUid")(function* (
	instance: InstanceRow,
	prepared: Prepared,
) {
	const entityRepo = yield* EntityRepository;
	const current = yield* entityRepo.findById(EntityId(instance.entityId));
	if (
		Option.contains(
			Option.map(current, (e) => e.logicalUid),
			prepared.uid,
		)
	) {
		return;
	}
	if (
		yield* entityRepo.existsByUid(
			CollectionId(instance.collectionId),
			prepared.uid,
		)
	) {
		return yield* uidConflict(prepared.entityType);
	}
});

/** Insert the entity, its component tree and the instance row */
const insertResource = traced("ObjectWriter.insertResource")(function* (
	collectionId: CollectionId,
	slug: Slug,
	prepared: Prepared,
) {
	const entityRepo = yield* EntityRepository;
	const componentRepo = yield* ComponentRepository;
	const instanceSvc = yield* InstanceService;
	const entity = yield* entityRepo.insert({
		entityType: prepared.entityType,
		logicalUid: prepared.uid,
	});
	const entityId = EntityId(entity.id);
	yield* componentRepo.insertTree(entityId, prepared.doc.root);
	const instance = yield* instanceSvc.put({
		collectionId,
		entityId,
		contentType: prepared.contentType,
		etag: prepared.etag,
		slug,
		contentLength: prepared.contentLength,
	});
	return { entityId, instanceId: InstanceId(instance.id) };
});

/** Replace an entity's component tree and refresh its instance row */
const replaceResource = traced("ObjectWriter.replaceResource")(function* (
	instance: InstanceRow,
	prepared: Prepared,
) {
	const componentRepo = yield* ComponentRepository;
	const entityRepo = yield* EntityRepository;
	const instanceSvc = yield* InstanceService;
	const entityId = EntityId(instance.entityId);
	yield* componentRepo.deleteByEntity(entityId);
	yield* entityRepo.updateLogicalUid(entityId, prepared.uid);
	yield* componentRepo.insertTree(entityId, prepared.doc.root);
	yield* instanceSvc.put(
		{
			collectionId: CollectionId(instance.collectionId),
			entityId,
			contentType: prepared.contentType,
			etag: prepared.etag,
			slug: Slug(instance.slug),
			contentLength: prepared.contentLength,
		},
		InstanceId(instance.id),
	);
});

/** The stored component tree of an instance, as a document */
const loadStoredDoc = traced("ObjectWriter.loadStoredDoc")(function* (
	instance: InstanceRow,
) {
	const componentRepo = yield* ComponentRepository;
	const root = yield* componentRepo.loadTree(
		EntityId(instance.entityId),
		"icalendar",
	);
	return Option.map(root, (r): IrDocument => ({ kind: "icalendar", root: r }));
});

/** Work that follows the commit: the RRULE index, the birthday calendar, and implicit scheduling (RFC 6638 §3.2) */
const afterWrite = traced("ObjectWriter.afterWrite")(function* (
	input: ObjectPut,
	written: {
		readonly entityId: EntityId;
		readonly instanceId: InstanceId;
		readonly collectionId: CollectionId;
		readonly previous: Option.Option<IrDocument>;
		readonly previousScheduleTag: Option.Option<string>;
	},
	prepared: Prepared,
) {
	if (prepared.entityType === "vcard") {
		yield* fireAndForgetBirthdayRegenerate(written.collectionId);
		return Option.none<string>();
	}
	const calIdx = yield* CalIndexRepository;
	yield* calIdx.indexRruleOccurrences(written.entityId);
	const scheduling = yield* SchedulingService;
	return yield* scheduling.processAfterPut({
		actingPrincipalId: input.actingPrincipalId,
		entityId: written.entityId,
		instanceId: written.instanceId,
		collectionId: written.collectionId,
		doc: prepared.doc,
		previousDoc: written.previous,
		previousScheduleTag: written.previousScheduleTag,
		suppressReply: input.suppressReply,
	});
});

/** The ETag to report: the stored one, unless the server added to what was sent or scheduling has since rewritten it */
const reportableEtag = traced("ObjectWriter.reportableEtag")(function* (
	instanceId: InstanceId,
	prepared: Prepared,
) {
	if (prepared.amended) {
		return Option.none<ETag>();
	}
	const instanceSvc = yield* InstanceService;
	const stored = yield* instanceSvc.findById(instanceId);
	return stored.etag === prepared.etag
		? Option.some(prepared.etag)
		: Option.none<ETag>();
});

const create = traced("ObjectWriter.create")(function* (
	input: ObjectPut & { readonly target: { readonly kind: "create" } },
) {
	const { collectionId, slug } = input.target;
	const acl = yield* AclService;
	yield* acl.check(
		input.actingPrincipalId,
		collectionId,
		"collection",
		"DAV:bind",
	);
	const prepared = yield* prepare(input.doc, input.doc);
	const collection = yield* (yield* CollectionService).findById(collectionId);
	yield* checkCollectionAccepts(collection, prepared);
	yield* checkNewUid(input, collectionId, prepared);
	if (prepared.entityType === "icalendar") {
		yield* (yield* SchedulingService).authorizeScheduling({
			actingPrincipalId: input.actingPrincipalId,
			collectionId,
			doc: prepared.doc,
			previous: Option.none(),
		});
	}

	const db = yield* DatabaseClient;
	const { entityId, instanceId } = yield* withTransaction(
		insertResource(collectionId, slug, prepared),
	).pipe(Effect.provideService(DatabaseClient, db));

	const scheduleTag = yield* afterWrite(
		input,
		{
			entityId,
			instanceId,
			collectionId,
			previous: Option.none(),
			previousScheduleTag: Option.none(),
		},
		prepared,
	);
	const result: ObjectPutResult = {
		created: true,
		entityId,
		instanceId,
		slug,
		uid: prepared.uid,
		etag: yield* reportableEtag(instanceId, prepared),
		scheduleTag,
	};
	return result;
});

const replace = traced("ObjectWriter.replace")(function* (
	input: ObjectPut & { readonly target: { readonly kind: "replace" } },
) {
	const { instance } = input.target;
	const instanceId = InstanceId(instance.id);
	const collectionId = CollectionId(instance.collectionId);
	const acl = yield* AclService;
	yield* acl.check(
		input.actingPrincipalId,
		instanceId,
		"instance",
		"DAV:write-content",
	);

	const scheduling = yield* SchedulingService;
	const previous =
		input.doc.kind === "icalendar"
			? yield* loadStoredDoc(instance)
			: Option.none<IrDocument>();
	const revised = yield* Option.match(previous, {
		onNone: () => Effect.succeed(input.doc),
		onSome: (oldDoc) =>
			scheduling.reviseOrganizerChange({
				actingPrincipalId: input.actingPrincipalId,
				collectionId,
				oldDoc,
				newDoc: input.doc,
			}),
	});
	const prepared = yield* prepare(revised, input.doc);
	const collection = yield* (yield* CollectionService).findById(collectionId);
	yield* checkCollectionAccepts(collection, prepared);
	yield* checkReplacedUid(instance, prepared);
	if (prepared.entityType === "icalendar") {
		yield* scheduling.authorizeScheduling({
			actingPrincipalId: input.actingPrincipalId,
			collectionId,
			doc: prepared.doc,
			previous,
		});
	}
	if (Option.isSome(previous)) {
		yield* scheduling.validateSchedulingChange({
			actingPrincipalId: input.actingPrincipalId,
			collectionId,
			oldDoc: previous.value,
			newDoc: prepared.doc,
		});
	}

	const db = yield* DatabaseClient;
	yield* withTransaction(replaceResource(instance, prepared)).pipe(
		Effect.provideService(DatabaseClient, db),
	);

	const entityId = EntityId(instance.entityId);
	const scheduleTag = yield* afterWrite(
		input,
		{
			entityId,
			instanceId,
			collectionId,
			previous,
			previousScheduleTag: Option.fromNullishOr(instance.scheduleTag),
		},
		prepared,
	);
	const result: ObjectPutResult = {
		created: false,
		entityId,
		instanceId,
		slug: Slug(instance.slug),
		uid: prepared.uid,
		etag: yield* reportableEtag(instanceId, prepared),
		scheduleTag,
	};
	return result;
});

const put = traced("ObjectWriter.put")(function* (input: ObjectPut) {
	const { target } = input;
	return target.kind === "create"
		? yield* create({ ...input, target })
		: yield* replace({ ...input, target });
});

/** Schedule the CANCEL or REPLY a calendar object's removal sends (RFC 6638 §3.2.2.3, §3.2.3.2), once the remover is allowed to send it; delivery is best effort, so it never blocks the delete */
const scheduleRemoval = traced("ObjectWriter.scheduleRemoval")(function* (
	input: ObjectRemove,
) {
	const stored = yield* loadStoredDoc(input.instance);
	if (Option.isNone(stored)) {
		return;
	}
	const scheduling = yield* SchedulingService;
	const collectionId = CollectionId(input.instance.collectionId);
	yield* scheduling.authorizeScheduling({
		actingPrincipalId: input.actingPrincipalId,
		collectionId,
		doc: stored.value,
		previous: Option.none(),
	});
	yield* Effect.ignore(
		scheduling.processAfterDelete({
			actingPrincipalId: input.actingPrincipalId,
			entityId: EntityId(input.instance.entityId),
			collectionId,
			doc: stored.value,
			suppressReply: input.suppressReply,
		}),
	);
});

const remove = traced("ObjectWriter.remove")(function* (input: ObjectRemove) {
	const collectionId = CollectionId(input.instance.collectionId);
	const acl = yield* AclService;
	yield* acl.check(
		input.actingPrincipalId,
		collectionId,
		"collection",
		"DAV:unbind",
	);
	const collection = yield* (yield* CollectionService).findById(collectionId);
	if (yield* isReadOnlyCollectionRow(collection)) {
		return yield* forbidden("DAV:need-privileges");
	}
	if (input.instance.contentType === "text/calendar") {
		yield* scheduleRemoval(input);
	}
	yield* (yield* InstanceService).delete(InstanceId(input.instance.id));
	if (input.instance.contentType === "text/vcard") {
		yield* fireAndForgetBirthdayRegenerate(collectionId);
	}
});

export const ObjectWriterLive = Layer.effect(
	ObjectWriter,
	Effect.gen(function* () {
		const context = yield* Effect.context<WriterDeps>();
		return {
			put: (input) => put(input).pipe(Effect.provideContext(context)),
			remove: (input) => remove(input).pipe(Effect.provideContext(context)),
		};
	}),
);
