// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Option } from "effect";
import type { Temporal } from "temporal-polyfill";
import type { IrComponent } from "#src/data/ir.ts";
import {
	type AppliedEdit,
	type FieldGroup,
	mergeEdit,
	propText,
	recurrenceEdit,
	sameCsv,
	sameText,
} from "#src/services/cal-edit/ical-form.ts";
import { buildVtodoComponent } from "./build-vtodo.ts";
import { parseVtodoToForm } from "./parse-vtodo.ts";
import type { TaskFormData } from "./types.ts";

/**
 * Applies a submitted task form to a stored VTODO.
 *
 * Only what the user changed is rewritten, exactly as for events (see apply-event-form.ts). `completedAt` is the COMPLETED stamp to write when the status changes.
 * Absent when the submitted form has no summary.
 */
export const applyTaskForm = (
	original: IrComponent,
	submitted: TaskFormData,
	completedAt: Option.Option<Temporal.ZonedDateTime>,
): Option.Option<AppliedEdit> => {
	const before = parseVtodoToForm(original);
	const form: TaskFormData = { ...submitted, timeZone: before.timeZone };

	const whenChanged =
		before.allDay !== form.allDay ||
		before.start !== form.start ||
		before.due !== form.due;
	const recurrence = recurrenceEdit(original, before, form, whenChanged);

	const groups: ReadonlyArray<FieldGroup> = [
		{
			props: ["SUMMARY"],
			changed: !sameText(before.summary, form.summary),
		},
		{
			props: ["DESCRIPTION"],
			changed: !sameText(before.description, form.description),
		},
		{
			props: ["LOCATION"],
			changed: !sameText(before.location, form.location),
		},
		{
			props: ["CATEGORIES"],
			changed: !sameCsv(before.categoriesCsv, form.categoriesCsv),
		},
		{ props: ["DTSTART", "DUE", "DURATION"], changed: whenChanged },
		...recurrence.groups,
		{
			props: ["STATUS", "COMPLETED"],
			changed: before.status !== form.status,
		},
		{ props: ["PRIORITY"], changed: before.priority !== form.priority },
		{
			props: ["PERCENT-COMPLETE"],
			changed: before.percentComplete !== form.percentComplete,
		},
	];

	return Option.map(
		buildVtodoComponent(
			propText(original, "UID"),
			form,
			completedAt,
			recurrence.baseRule,
		),
		(rebuilt) => ({
			component: mergeEdit(original, rebuilt, groups),
			dropOverrides: recurrence.dropExceptions,
		}),
	);
};
