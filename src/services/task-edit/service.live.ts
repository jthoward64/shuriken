// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer, Option } from "effect";
import { Temporal } from "temporal-polyfill";
import {
	editTargetOf,
	removeComponents,
	replaceComponent,
	seriesOf,
} from "#src/data/icalendar/series.ts";
import type { IrComponent, IrDocument } from "#src/data/ir.ts";
import { InternalError } from "#src/domain/errors.ts";
import {
	type CollectionId,
	EntityId,
	type InstanceId,
	type PrincipalId,
} from "#src/domain/ids.ts";
import { slugFromUid } from "#src/domain/types/path.ts";
import type { AppliedEdit } from "#src/services/cal-edit/ical-form.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { InstanceService } from "#src/services/instance/index.ts";
import {
	type ObjectPutResult,
	ObjectWriter,
} from "#src/services/object-writer/service.ts";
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

/** The task document a form describes, or the invalid-form error */
const requireDoc = (
	doc: Option.Option<IrDocument>,
): Effect.Effect<IrDocument, InternalError> =>
	Option.match(doc, {
		onNone: () => Effect.fail(invalidFormError()),
		onSome: Effect.succeed,
	});

const toEditResult = (result: ObjectPutResult) => ({
	entityId: result.entityId,
	instanceId: result.instanceId,
	slug: result.slug,
	uid: result.uid,
});

const create = Effect.fn("TaskEditService.create")(function* (
	actingPrincipalId: PrincipalId,
	calendarId: CollectionId,
	form: TaskFormData,
) {
	const uid = newUid();
	const doc = yield* requireDoc(
		Option.map(
			buildVtodoComponent(uid, form, resolveCompletedAt(form, null)),
			wrapInDoc,
		),
	);
	const writer = yield* ObjectWriter;
	const result = yield* writer.put({
		actingPrincipalId,
		target: {
			kind: "create",
			collectionId: calendarId,
			slug: slugFromUid(uid, "task", ".ics"),
		},
		doc,
		suppressReply: false,
	});
	return toEditResult(result);
});

const update = Effect.fn("TaskEditService.update")(function* (
	actingPrincipalId: PrincipalId,
	instanceId: InstanceId,
	form: TaskFormData,
) {
	const existing = yield* (yield* InstanceService).findById(instanceId);
	const componentRepo = yield* ComponentRepository;
	const storedRoot = yield* componentRepo.loadTree(
		EntityId(existing.entityId),
		"icalendar",
	);
	const doc = yield* requireDoc(
		editedDocument(storedRoot, form, `${existing.entityId}@shuriken`),
	);
	const writer = yield* ObjectWriter;
	const result = yield* writer.put({
		actingPrincipalId,
		target: { kind: "replace", instance: existing },
		doc,
		suppressReply: false,
	});
	return toEditResult(result);
});

const del = Effect.fn("TaskEditService.delete")(function* (
	actingPrincipalId: PrincipalId,
	instanceId: InstanceId,
) {
	const instance = yield* (yield* InstanceService).findById(instanceId);
	const writer = yield* ObjectWriter;
	yield* writer.remove({ actingPrincipalId, instance, suppressReply: false });
});

export const TaskEditServiceLive = Layer.effect(
	TaskEditService,
	Effect.gen(function* () {
		const context = yield* Effect.context<
			ComponentRepository | InstanceService | ObjectWriter
		>();
		return {
			create: (actingPrincipalId, calendarId, form) =>
				create(actingPrincipalId, calendarId, form).pipe(
					Effect.provideContext(context),
				),
			update: (actingPrincipalId, instanceId, form) =>
				update(actingPrincipalId, instanceId, form).pipe(
					Effect.provideContext(context),
				),
			delete: (actingPrincipalId, instanceId) =>
				del(actingPrincipalId, instanceId).pipe(Effect.provideContext(context)),
		};
	}),
);
