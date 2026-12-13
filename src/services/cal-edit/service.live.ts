// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer, Option } from "effect";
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
import { traced } from "#src/observability/traced.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { InstanceService } from "#src/services/instance/index.ts";
import {
	type ObjectPutResult,
	ObjectWriter,
} from "#src/services/object-writer/service.ts";
import { applyEventForm } from "./apply-event-form.ts";
import { buildVeventComponent } from "./build-vevent.ts";
import type { AppliedEdit } from "./ical-form.ts";
import { CalEditService } from "./service.ts";
import type { EventFormData } from "./types.ts";

// ---------------------------------------------------------------------------
// Live CalEditService, see service.ts. An update applies the form to the
// stored VCALENDAR in place (see apply-event-form.ts), so properties the form
// does not show, sibling overrides and VTIMEZONEs all survive an edit.
// ---------------------------------------------------------------------------

const wrapInDoc = (vevent: IrComponent): IrDocument => ({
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
		components: [vevent],
	},
});

const newUid = (): string => `${crypto.randomUUID()}@shuriken`;

/** The error for a submitted form that does not build a valid event */
const invalidFormError = (): InternalError =>
	new InternalError({ cause: new Error("invalid event form") });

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
			? removeComponents(edited, seriesOf(edited, "VEVENT").overrides)
			: edited,
	};
};

/** The document an update writes: the form applied to the stored object, or a fresh object when nothing usable is stored; absent when the form is invalid */
const editedDocument = (
	stored: Option.Option<IrComponent>,
	form: EventFormData,
	fallbackUid: string,
): Option.Option<IrDocument> =>
	Option.match(
		Option.flatMap(stored, (root) =>
			Option.map(editTargetOf(root, "VEVENT"), (target) => ({ root, target })),
		),
		{
			onNone: () =>
				Option.map(buildVeventComponent(fallbackUid, form), wrapInDoc),
			onSome: ({ root, target }) =>
				Option.map(applyEventForm(target, form), (applied) =>
					withEdit(root, target, applied),
				),
		},
	);

/** The event document a form describes, or the invalid-form error */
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

const create = traced("CalEditService.create")(function* (
	actingPrincipalId: PrincipalId,
	calendarId: CollectionId,
	form: EventFormData,
	uidOverride?: string,
) {
	const uid = uidOverride ?? newUid();
	const doc = yield* requireDoc(
		Option.map(buildVeventComponent(uid, form), wrapInDoc),
	);
	const writer = yield* ObjectWriter;
	const result = yield* writer.put({
		actingPrincipalId,
		target: {
			kind: "create",
			collectionId: calendarId,
			slug: slugFromUid(uid, "event", ".ics"),
		},
		doc,
		suppressReply: false,
	});
	return toEditResult(result);
});

const update = traced("CalEditService.update")(function* (
	actingPrincipalId: PrincipalId,
	instanceId: InstanceId,
	form: EventFormData,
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

const del = traced("CalEditService.delete")(function* (
	actingPrincipalId: PrincipalId,
	instanceId: InstanceId,
) {
	const instance = yield* (yield* InstanceService).findById(instanceId);
	const writer = yield* ObjectWriter;
	yield* writer.remove({ actingPrincipalId, instance, suppressReply: false });
});

export const CalEditServiceLive = Layer.effect(
	CalEditService,
	Effect.gen(function* () {
		const context = yield* Effect.context<
			ComponentRepository | InstanceService | ObjectWriter
		>();
		return {
			create: (actingPrincipalId, calendarId, form, uidOverride) =>
				create(actingPrincipalId, calendarId, form, uidOverride).pipe(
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
