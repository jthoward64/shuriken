// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Option } from "effect";
import type { Temporal } from "temporal-polyfill";
import type { IrComponent, IrProperty } from "#src/data/ir.ts";
import {
	buildDateProp,
	buildRuleValue,
	ruleProp,
	textProp,
} from "#src/services/cal-edit/ical-form.ts";
import type { TaskFormData } from "./types.ts";

// ---------------------------------------------------------------------------
// buildVtodoComponent — pure form → VTODO IR mapper.
//
// Mirrors `buildVeventComponent` (cal-edit), with DTSTART/DUE in place of
// DTSTART/DTEND; both optional per RFC 5545 section 3.6.2.
//
// COMPLETED is not form-owned: `completedAt` is supplied by the caller
// (service.live.ts), which knows whether this is a fresh completion (stamp
// now), a preserved prior completion (carry the existing value), or absent
// (task isn't COMPLETED, so omit it).
// ---------------------------------------------------------------------------

const buildIntProp = (name: string, raw: string): Option.Option<IrProperty> => {
	const n = raw === "" ? Number.NaN : Number.parseInt(raw, 10);
	return Number.isFinite(n)
		? Option.some({
				name,
				parameters: [],
				value: { type: "INTEGER" as const, value: n },
				isKnown: true,
			})
		: Option.none();
};

/** Builds a VTODO from the form, absent when it has no summary; `baseRule` keeps a stored RRULE's other parts */
export const buildVtodoComponent = (
	uid: string,
	form: TaskFormData,
	completedAt: Option.Option<Temporal.ZonedDateTime>,
	baseRule: Option.Option<string> = Option.none(),
): Option.Option<IrComponent> =>
	form.summary === ""
		? Option.none()
		: Option.some(assembleVtodo(uid, form, completedAt, baseRule));

/** Assembles the VTODO body once the form is known to carry a summary. */
const assembleVtodo = (
	uid: string,
	form: TaskFormData,
	completedAt: Option.Option<Temporal.ZonedDateTime>,
	baseRule: Option.Option<string>,
): IrComponent => {
	const dtstart = buildDateProp(
		"DTSTART",
		form.start,
		form.allDay,
		form.timeZone,
	);
	const due = buildDateProp("DUE", form.due, form.allDay, form.timeZone);
	const props: Array<IrProperty> = [
		textProp("UID", uid),
		textProp("SUMMARY", form.summary),
		...Option.toArray(dtstart),
		...Option.toArray(due),
	];
	if (form.description !== "") {
		props.push(textProp("DESCRIPTION", form.description));
	}
	if (form.location !== "") {
		props.push(textProp("LOCATION", form.location));
	}
	const categories = form.categoriesCsv
		.split(",")
		.map((c) => c.trim())
		.filter((c) => c !== "");
	if (categories.length > 0) {
		props.push({
			name: "CATEGORIES",
			parameters: [],
			value: { type: "TEXT_LIST", value: categories },
			isKnown: true,
		});
	}
	if (form.status !== "") {
		props.push(textProp("STATUS", form.status));
	}
	props.push(
		...Option.toArray(
			Option.map(completedAt, (value) => ({
				name: "COMPLETED",
				parameters: [],
				value: { type: "DATE_TIME" as const, value },
				isKnown: true,
			})),
		),
	);
	props.push(...Option.toArray(buildIntProp("PRIORITY", form.priority)));
	props.push(
		...Option.toArray(buildIntProp("PERCENT-COMPLETE", form.percentComplete)),
	);
	// UNTIL is anchored to DTSTART, or to DUE for a task with no start
	const anchor = Option.getOrUndefined(Option.orElse(dtstart, () => due));
	props.push(
		...Option.toArray(
			Option.map(buildRuleValue(form, anchor, baseRule), ruleProp),
		),
	);

	return {
		name: "VTODO",
		properties: props,
		components: [],
	};
};
