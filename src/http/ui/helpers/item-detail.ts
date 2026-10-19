// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Option } from "effect";
import { Temporal } from "temporal-polyfill";
import {
	addDuration,
	componentDuration,
	type EventTime,
	eventTimeOf,
	instantOf,
	occurrenceAt,
	type RecurrenceKey,
	startOf,
} from "#src/data/icalendar/occurrences.ts";
import type { ResolutionZone } from "#src/data/icalendar/resolve-floating.ts";
import {
	editTargetOf,
	isOverride,
	type SeriesComponentName,
	seriesOf,
} from "#src/data/icalendar/series.ts";
import type { IrComponent, IrProperty } from "#src/data/ir.ts";
import {
	propText,
	ruleValueOf,
	textOf,
} from "#src/services/cal-edit/ical-form.ts";
import { priorityLabel, taskStatusLabel } from "./task-labels.ts";
import {
	formatRange,
	formatWhen,
	fullDayLabel,
	recurrenceLabel,
} from "./when-format.ts";

export type ParticipationStatus =
	| "accepted"
	| "declined"
	| "tentative"
	| "needs-action"
	| "delegated";

const PARTSTATS: Readonly<Record<string, ParticipationStatus>> = {
	ACCEPTED: "accepted",
	DECLINED: "declined",
	TENTATIVE: "tentative",
	"NEEDS-ACTION": "needs-action",
	DELEGATED: "delegated",
};

/** An organizer or attendee as the pane shows them */
export interface PersonView {
	readonly address: string;
	/** CN, or "" when the property has none */
	readonly name: string;
	readonly status: Option.Option<ParticipationStatus>;
	readonly optional: boolean;
}

/** The component being shown, with the times of the selected occurrence */
export interface ViewedItem {
	readonly component: IrComponent;
	readonly start: Option.Option<EventTime>;
	readonly end: Option.Option<EventTime>;
	/** The series rule, read from the master even when an override is shown */
	readonly rule: Option.Option<string>;
	/** True when the selected occurrence was changed from the series */
	readonly changedOccurrence: boolean;
}

/** Fields shared by the event and task detail views */
export interface ItemDetail {
	readonly title: string;
	readonly when: Option.Option<string>;
	readonly recurrence: Option.Option<string>;
	readonly changedOccurrence: boolean;
	readonly location: string;
	readonly description: string;
	readonly organizer: Option.Option<PersonView>;
	readonly attendees: ReadonlyArray<PersonView>;
	readonly categories: ReadonlyArray<string>;
}

const MAILTO = /^mailto:/iu;
const QUOTED = /^"(.*)"$/u;

const param = (p: IrProperty, name: string): string => {
	const raw = p.parameters.find((x) => x.name.toUpperCase() === name)?.value;
	return raw === undefined ? "" : raw.replace(QUOTED, "$1");
};

const personOf = (p: IrProperty): PersonView => {
	const role = param(p, "ROLE").toUpperCase();
	return {
		address: textOf(p).replace(MAILTO, ""),
		name: param(p, "CN"),
		status: Option.fromNullishOr(PARTSTATS[param(p, "PARTSTAT").toUpperCase()]),
		optional: role === "OPT-PARTICIPANT" || role === "NON-PARTICIPANT",
	};
};

const categoriesOf = (c: IrComponent): ReadonlyArray<string> =>
	c.properties
		.filter((p) => p.name === "CATEGORIES")
		.flatMap((p) =>
			p.value.type === "TEXT_LIST" ? p.value.value : [textOf(p)],
		)
		.map((s) => s.trim())
		.filter((s) => s !== "");

// The component's own end, from DTEND/DUE or DURATION
const endOf = (
	c: IrComponent,
	start: Option.Option<EventTime>,
): Option.Option<EventTime> =>
	Option.flatMap(start, (s) =>
		Option.map(componentDuration(c, s), (d) => addDuration(s, d)),
	);

/**
 * The item a preview shows: the occurrence `key` names when given, else the series itself.
 *
 * Absent when the object holds no such component, or the key names no occurrence.
 */
export const viewedItem = (
	root: IrComponent,
	name: SeriesComponentName,
	key: Option.Option<RecurrenceKey>,
	zone: ResolutionZone,
): Option.Option<ViewedItem> => {
	const rule = Option.flatMap(seriesOf(root, name).master, ruleValueOf);
	return Option.match(key, {
		onSome: (k) =>
			Option.map(occurrenceAt(root, name, k, zone), (occ) => ({
				component: occ.component,
				start: Option.some(occ.start),
				end: occ.end,
				rule,
				changedOccurrence: occ.kind === "override",
			})),
		onNone: () =>
			Option.map(editTargetOf(root, name), (component) => {
				const start = startOf(component);
				return {
					component,
					start,
					end: endOf(component, start),
					rule,
					changedOccurrence: isOverride(component),
				};
			}),
	});
};

/** The detail view of an item */
export const itemDetailOf = (item: ViewedItem): ItemDetail => {
	const c = item.component;
	const organizer = c.properties.find((p) => p.name === "ORGANIZER");
	return {
		title: propText(c, "SUMMARY"),
		when: Option.map(item.start, (s) => formatRange(s, item.end)),
		recurrence: Option.map(item.rule, recurrenceLabel),
		changedOccurrence: item.changedOccurrence,
		location: propText(c, "LOCATION"),
		description: propText(c, "DESCRIPTION"),
		organizer: Option.map(Option.fromNullishOr(organizer), personOf),
		attendees: c.properties.filter((p) => p.name === "ATTENDEE").map(personOf),
		categories: categoriesOf(c),
	};
};

/** What a free-busy-only viewer may see: that the time is taken */
export const redactedDetail = (d: ItemDetail): ItemDetail => ({
	title: "Busy",
	when: d.when,
	recurrence: Option.none(),
	changedOccurrence: false,
	location: "",
	description: "",
	organizer: Option.none(),
	attendees: [],
	categories: [],
});

/** A task's detail: the shared fields plus its due date and progress */
export interface TaskDetail extends ItemDetail {
	readonly due: Option.Option<string>;
	readonly overdue: boolean;
	readonly statusLabel: string;
	readonly completed: boolean;
	readonly priority: Option.Option<string>;
	readonly percentComplete: Option.Option<number>;
}

const intProp = (c: IrComponent, name: string): number | null => {
	const v = c.properties.find((p) => p.name === name)?.value;
	return v?.type === "INTEGER" ? v.value : null;
};

/** The detail view of a task; "when" is its start alone, since the due date is shown on its own */
export const taskDetailOf = (
	item: ViewedItem,
	now: Temporal.Instant,
	zone: ResolutionZone,
): TaskDetail => {
	const c = item.component;
	const status = propText(c, "STATUS").toUpperCase();
	const completed = status === "COMPLETED";
	const dueProp = c.properties.find((p) => p.name === "DUE");
	const due = dueProp === undefined ? Option.none() : eventTimeOf(dueProp);
	const shared = itemDetailOf({ ...item, end: Option.none() });
	return {
		...shared,
		when: Option.map(item.start, (s) => formatWhen(s, fullDayLabel)),
		due: Option.map(due, (d) => formatWhen(d, fullDayLabel)),
		overdue:
			!completed &&
			Option.exists(
				due,
				(d) => Temporal.Instant.compare(instantOf(d, zone), now) < 0,
			),
		statusLabel: taskStatusLabel(status),
		completed,
		priority: priorityLabel(intProp(c, "PRIORITY")),
		percentComplete: Option.fromNullishOr(intProp(c, "PERCENT-COMPLETE")),
	};
};
