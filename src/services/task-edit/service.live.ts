// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer, Option } from "effect";
import { Temporal } from "temporal-polyfill";
import { makeEtag } from "#src/data/etag.ts";
import { encodeICalendar } from "#src/data/icalendar/codec.ts";
import {
	editTargetOf,
	removeComponents,
	replaceComponent,
	seriesOf,
} from "#src/data/icalendar/series.ts";
import type { IrComponent, IrDocument } from "#src/data/ir.ts";
import { DatabaseClient } from "#src/db/client.ts";
import { withTransaction } from "#src/db/transaction.ts";
import {
	type DatabaseError,
	type DavError,
	InternalError,
} from "#src/domain/errors.ts";
import { CollectionId, EntityId, type InstanceId } from "#src/domain/ids.ts";
import { Slug, slugFromUid } from "#src/domain/types/path.ts";
import { ETag } from "#src/domain/types/strings.ts";
import {
	type AppliedEdit,
	propText,
} from "#src/services/cal-edit/ical-form.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { EntityRepository } from "#src/services/entity/index.ts";
import { InstanceService } from "#src/services/instance/index.ts";
import { applyTaskForm } from "./apply-task-form.ts";
import { buildVtodoComponent } from "./build-vtodo.ts";
import { TaskEditService } from "./service.ts";
import type { TaskFormData } from "./types.ts";

// ---------------------------------------------------------------------------
// Live TaskEditService, see service.ts. An update applies the form to the
// stored VCALENDAR in place (see apply-task-form.ts), so properties the form
// does not show, sibling overrides and VTIMEZONEs all survive an edit.
// COMPLETED is server-stamped (see `resolveCompletedAt`).
// ---------------------------------------------------------------------------

const wrapInDoc = (vtodo: IrComponent): IrDocument => ({
	kind: "icalendar",
	root: {
		name: "VCALENDAR",
		properties: [
			{
				name: "VERSION",
				parameters: [],
				value: { type: "TEXT", value: "2.0" },
				isKnown: true,
			},
			{
				name: "PRODID",
				parameters: [],
				value: { type: "TEXT", value: "-//shuriken//calendar//EN" },
				isKnown: true,
			},
		],
		components: [vtodo],
	},
});

const newUid = (): string => `${crypto.randomUUID()}@shuriken`;

/** Existing COMPLETED value on the prior VTODO tree, if any. */
const existingCompletedAt = (
	existing: IrComponent | null,
): Option.Option<Temporal.ZonedDateTime> => {
	const prop = existing?.properties.find((p) => p.name === "COMPLETED");
	return prop && prop.value.type === "DATE_TIME"
		? Option.some(prop.value.value)
		: Option.none();
};

const existingStatus = (existing: IrComponent | null): string => {
	const prop = existing?.properties.find((p) => p.name === "STATUS");
	return prop && prop.value.type === "TEXT" ? prop.value.value : "";
};

/**
 * Resolve the COMPLETED timestamp to write: absent when the form's status isn't
 * COMPLETED; the prior value when the task was already COMPLETED (don't
 * restamp on unrelated edits); a fresh stamp on transition into COMPLETED.
 */
const resolveCompletedAt = (
	form: TaskFormData,
	existing: IrComponent | null,
): Option.Option<Temporal.ZonedDateTime> => {
	if (form.status !== "COMPLETED") {
		return Option.none();
	}
	const prior =
		existingStatus(existing) === "COMPLETED"
			? existingCompletedAt(existing)
			: Option.none();
	return Option.orElse(prior, () =>
		Option.some(Temporal.Now.zonedDateTimeISO("UTC")),
	);
};

/** The error for a submitted form that does not build a valid task */
const invalidFormError = (): InternalError =>
	new InternalError({ cause: new Error("invalid task form") });

/** The stored root with the edit target replaced, dropping overrides the new pattern no longer has */
const withEdit = (
	root: IrComponent,
	target: IrComponent,
	applied: AppliedEdit,
): IrDocument => {
	const edited = replaceComponent(root, target, applied.component);
	return {
		kind: "icalendar",
		root: applied.dropOverrides
			? removeComponents(edited, seriesOf(edited, "VTODO").overrides)
			: edited,
	};
};

/** The document an update writes: the form applied to the stored object, or a fresh object when nothing usable is stored; absent when the form is invalid */
const editedDocument = (
	stored: Option.Option<IrComponent>,
	form: TaskFormData,
	fallbackUid: string,
): Option.Option<IrDocument> =>
	Option.match(
		Option.flatMap(stored, (root) =>
			Option.map(editTargetOf(root, "VTODO"), (target) => ({ root, target })),
		),
		{
			onNone: () =>
				Option.map(
					buildVtodoComponent(
						fallbackUid,
						form,
						resolveCompletedAt(form, null),
					),
					wrapInDoc,
				),
			onSome: ({ root, target }) =>
				Option.map(
					applyTaskForm(target, form, resolveCompletedAt(form, target)),
					(applied) => withEdit(root, target, applied),
				),
		},
	);

/** Persists a new task: entity row, VCALENDAR tree and collection instance. */
const insertTask = Effect.fn("TaskEditService.insertTask")(function* (input: {
	readonly calendarId: CollectionId;
	readonly uid: string;
	readonly root: IrComponent;
	readonly etag: ETag;
	readonly slug: Slug;
	readonly contentLength: number;
}) {
	const componentRepo = yield* ComponentRepository;
	const entityRepo = yield* EntityRepository;
	const instanceSvc = yield* InstanceService;
	const entityRow = yield* entityRepo.insert({
		entityType: "icalendar",
		logicalUid: input.uid,
	});
	const eid = EntityId(entityRow.id);
	// Match DAV PUT convention: store the VCALENDAR root, not the bare
	// VTODO, so readers (REPORT, the tasks list) find it under
	// tree.components.
	yield* componentRepo.insertTree(eid, input.root);
	const instance = yield* instanceSvc.put({
		collectionId: input.calendarId,
		entityId: eid,
		contentType: "text/calendar",
		etag: input.etag,
		slug: input.slug,
		contentLength: input.contentLength,
	});
	return { entityId: eid, instanceId: instance.id as InstanceId };
});

/** Rewrites an existing task's tree and bumps its instance etag. */
const rewriteTask = Effect.fn("TaskEditService.rewriteTask")(function* (input: {
	readonly collectionId: CollectionId;
	readonly entityId: EntityId;
	readonly instanceId: InstanceId;
	readonly root: IrComponent;
	readonly etag: ETag;
	readonly slug: Slug;
	readonly contentLength: number;
}) {
	const componentRepo = yield* ComponentRepository;
	const instanceSvc = yield* InstanceService;
	yield* componentRepo.deleteByEntity(input.entityId);
	yield* componentRepo.insertTree(input.entityId, input.root);
	yield* instanceSvc.put(
		{
			collectionId: input.collectionId,
			entityId: input.entityId,
			contentType: "text/calendar",
			etag: input.etag,
			slug: input.slug,
			contentLength: input.contentLength,
		},
		input.instanceId,
	);
});

const create = (
	calendarId: CollectionId,
	form: TaskFormData,
): Effect.Effect<
	{
		readonly entityId: EntityId;
		readonly instanceId: InstanceId;
		readonly slug: string;
		readonly uid: string;
	},
	DatabaseError | DavError | InternalError,
	ComponentRepository | DatabaseClient | EntityRepository | InstanceService
> =>
	Effect.gen(function* () {
		const db = yield* DatabaseClient;

		const uid = newUid();
		const vtodo = yield* Option.match(
			buildVtodoComponent(uid, form, resolveCompletedAt(form, null)),
			{
				onNone: () => Effect.fail(invalidFormError()),
				onSome: Effect.succeed,
			},
		);
		const doc = wrapInDoc(vtodo);
		const canonical = yield* encodeICalendar(doc);
		const etag = ETag(yield* makeEtag(canonical));
		const slug = slugFromUid(uid, "task", ".ics");
		const contentLength = new TextEncoder().encode(canonical).byteLength;

		const result = yield* withTransaction(
			insertTask({
				calendarId,
				uid,
				root: doc.root,
				etag,
				slug,
				contentLength,
			}),
		).pipe(Effect.provideService(DatabaseClient, db));

		return {
			entityId: result.entityId,
			instanceId: result.instanceId,
			slug,
			uid,
		};
	});

const update = (
	instanceId: InstanceId,
	form: TaskFormData,
): Effect.Effect<
	{
		readonly entityId: EntityId;
		readonly instanceId: InstanceId;
		readonly slug: string;
		readonly uid: string;
	},
	DatabaseError | DavError | InternalError,
	ComponentRepository | DatabaseClient | EntityRepository | InstanceService
> =>
	Effect.gen(function* () {
		const componentRepo = yield* ComponentRepository;
		const instanceSvc = yield* InstanceService;
		const db = yield* DatabaseClient;

		const existing = yield* instanceSvc.findById(instanceId);
		const entityId = EntityId(existing.entityId);
		const storedRoot = yield* componentRepo.loadTree(entityId, "icalendar");
		const doc = yield* Option.match(
			editedDocument(storedRoot, form, `${existing.entityId}@shuriken`),
			{
				onNone: () => Effect.fail(invalidFormError()),
				onSome: Effect.succeed,
			},
		);
		const finalUid = Option.getOrElse(
			Option.filter(
				Option.map(editTargetOf(doc.root, "VTODO"), (c) => propText(c, "UID")),
				(uid) => uid !== "",
			),
			() => `${existing.entityId}@shuriken`,
		);
		const canonical = yield* encodeICalendar(doc);
		const etag = ETag(yield* makeEtag(canonical));
		const contentLength = new TextEncoder().encode(canonical).byteLength;

		yield* withTransaction(
			rewriteTask({
				collectionId: CollectionId(existing.collectionId),
				entityId,
				instanceId,
				root: doc.root,
				etag,
				slug: Slug(existing.slug),
				contentLength,
			}),
		).pipe(Effect.provideService(DatabaseClient, db));

		return {
			entityId,
			instanceId,
			slug: existing.slug,
			uid: finalUid,
		};
	});

const del = (
	instanceId: InstanceId,
): Effect.Effect<
	void,
	DatabaseError | DavError | InternalError,
	InstanceService
> =>
	Effect.gen(function* () {
		const instanceSvc = yield* InstanceService;
		yield* instanceSvc.delete(instanceId);
	});

export const TaskEditServiceLive = Layer.effect(
	TaskEditService,
	Effect.gen(function* () {
		const componentRepo = yield* ComponentRepository;
		const db = yield* DatabaseClient;
		const entityRepo = yield* EntityRepository;
		const instanceSvc = yield* InstanceService;
		return {
			create: (calendarId, form) =>
				create(calendarId, form).pipe(
					Effect.provideService(ComponentRepository, componentRepo),
					Effect.provideService(DatabaseClient, db),
					Effect.provideService(EntityRepository, entityRepo),
					Effect.provideService(InstanceService, instanceSvc),
				),
			update: (instanceId, form) =>
				update(instanceId, form).pipe(
					Effect.provideService(ComponentRepository, componentRepo),
					Effect.provideService(DatabaseClient, db),
					Effect.provideService(EntityRepository, entityRepo),
					Effect.provideService(InstanceService, instanceSvc),
				),
			delete: (instanceId) =>
				del(instanceId).pipe(
					Effect.provideService(InstanceService, instanceSvc),
				),
		};
	}),
);
