// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { IrComponent, IrProperty } from "#src/data/ir.ts";
import {
	endFromDuration,
	isAllDayProp,
	isoForProp,
	parseRecurrence,
	propText,
	textOf,
	timeFormOf,
} from "#src/services/cal-edit/ical-form.ts";
import type { TaskFormData, TaskStatus } from "./types.ts";
import { emptyTaskForm } from "./types.ts";

const VALID_STATUSES: ReadonlySet<string> = new Set([
	"NEEDS-ACTION",
	"IN-PROCESS",
	"COMPLETED",
	"CANCELLED",
]);

const prop = (c: IrComponent, name: string): IrProperty | undefined =>
	c.properties.find((p) => p.name === name);

const intText = (c: IrComponent, name: string): string => {
	const p = prop(c, name);
	if (p === undefined) {
		return "";
	}
	return p.value.type === "INTEGER" ? String(p.value.value) : textOf(p);
};

const categoriesOf = (c: IrComponent): string =>
	c.properties
		.filter((p) => p.name === "CATEGORIES")
		.flatMap((p) =>
			p.value.type === "TEXT_LIST" ? p.value.value : [textOf(p)],
		)
		.join(", ");

const statusOf = (c: IrComponent): TaskStatus => {
	const raw = propText(c, "STATUS").toUpperCase();
	return VALID_STATUSES.has(raw) ? (raw as TaskStatus) : "";
};

/** The form's view of a VTODO; the edit service keeps every property the form does not show */
export const parseVtodoToForm = (vtodo: IrComponent): TaskFormData => {
	const dtstart = prop(vtodo, "DTSTART");
	const dueProp = prop(vtodo, "DUE");
	// DTSTART governs all-day and time form; DUE stands in when a task has no start
	const anchor = dtstart ?? dueProp;
	return {
		...emptyTaskForm,
		summary: propText(vtodo, "SUMMARY"),
		description: propText(vtodo, "DESCRIPTION"),
		location: propText(vtodo, "LOCATION"),
		categoriesCsv: categoriesOf(vtodo),
		allDay: anchor !== undefined && isAllDayProp(anchor),
		start: dtstart === undefined ? "" : isoForProp(dtstart),
		due:
			dueProp === undefined
				? endFromDuration(dtstart, prop(vtodo, "DURATION"))
				: isoForProp(dueProp),
		timeZone: anchor === undefined ? "" : timeFormOf(anchor),
		status: statusOf(vtodo),
		priority: intText(vtodo, "PRIORITY"),
		percentComplete: intText(vtodo, "PERCENT-COMPLETE"),
		...parseRecurrence(prop(vtodo, "RRULE"), anchor),
	};
};
