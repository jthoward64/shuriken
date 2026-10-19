// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Option } from "effect";
import { Temporal } from "temporal-polyfill";

// The edit forms carry two sets of time inputs, timed (`YYYY-MM-DDTHH:mm`) and all-day (`YYYY-MM-DD`), and CSS shows the one the all-day box selects. The server reads the set that matches it.

/** Values for both input sets of an event's start and end */
export interface EventWhenInputs {
	readonly start: string;
	readonly end: string;
	readonly startDate: string;
	/** Inclusive: the last day the event covers */
	readonly endDate: string;
}

/** Values for both input sets of a task's start and due */
export interface TaskWhenInputs {
	readonly start: string;
	readonly due: string;
	readonly startDate: string;
	readonly dueDate: string;
}

const DEFAULT_START_TIME = "T09:00";
const DEFAULT_END_TIME = "T10:00";

const plainDate = Option.liftThrowable((raw: string) =>
	Temporal.PlainDate.from(raw),
);

const datePart = (raw: string): string => raw.slice(0, "YYYY-MM-DD".length);

const shiftDays = (raw: string, days: number): string =>
	Option.getOrElse(
		Option.map(plainDate(raw), (d) => d.add({ days }).toString()),
		() => raw,
	);

/** Pre-fills both sets from an event form, so switching the all-day box keeps the date */
export const eventWhenInputs = (form: {
	readonly allDay: boolean;
	readonly start: string;
	readonly end: string;
}): EventWhenInputs => {
	if (!form.allDay) {
		const startDate = datePart(form.start);
		return {
			start: form.start,
			end: form.end,
			startDate,
			endDate: form.end === "" ? startDate : datePart(form.end),
		};
	}
	// DTEND is exclusive; the picker shows the last day covered
	const endDate = form.end === "" ? form.start : shiftDays(form.end, -1);
	return {
		start: form.start === "" ? "" : `${form.start}${DEFAULT_START_TIME}`,
		end: form.start === "" ? "" : `${form.start}${DEFAULT_END_TIME}`,
		startDate: form.start,
		// A malformed stored end that precedes the start shows as a one-day event
		endDate: endDate.localeCompare(form.start) < 0 ? form.start : endDate,
	};
};

/** The start and end the event form submitted; an all-day end becomes exclusive, and blank for a one-day event */
export const eventWhenFromInputs = (
	allDay: boolean,
	inputs: EventWhenInputs,
): { readonly start: string; readonly end: string } => {
	if (!allDay) {
		return { start: inputs.start, end: inputs.end };
	}
	const oneDay = inputs.endDate === "" || inputs.endDate <= inputs.startDate;
	return {
		start: inputs.startDate,
		end: oneDay ? "" : shiftDays(inputs.endDate, 1),
	};
};

/** Pre-fills both sets from a task form; a due date is a point in time, not an exclusive end */
export const taskWhenInputs = (form: {
	readonly allDay: boolean;
	readonly start: string;
	readonly due: string;
}): TaskWhenInputs =>
	form.allDay
		? {
				start: form.start === "" ? "" : `${form.start}${DEFAULT_START_TIME}`,
				due: form.due === "" ? "" : `${form.due}${DEFAULT_START_TIME}`,
				startDate: form.start,
				dueDate: form.due,
			}
		: {
				start: form.start,
				due: form.due,
				startDate: datePart(form.start),
				dueDate: datePart(form.due),
			};

/** The start and due the task form submitted */
export const taskWhenFromInputs = (
	allDay: boolean,
	inputs: TaskWhenInputs,
): { readonly start: string; readonly due: string } =>
	allDay
		? { start: inputs.startDate, due: inputs.dueDate }
		: { start: inputs.start, due: inputs.due };

/** COUNT and UNTIL as the repeat section submitted them; the "Ends" choice clears the one not picked, and both stay when it is absent */
export const recurrenceBoundsFromInputs = (inputs: {
	readonly ends: string;
	readonly count: string;
	readonly until: string;
}): { readonly recurrenceCount: string; readonly recurrenceUntil: string } => {
	const keepCount = inputs.ends === "" || inputs.ends === "count";
	const keepUntil = inputs.ends === "" || inputs.ends === "until";
	return {
		recurrenceCount: keepCount ? inputs.count : "",
		recurrenceUntil: keepUntil ? inputs.until : "",
	};
};
