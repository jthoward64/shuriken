// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Option } from "effect";
import type { IrComponent, IrProperty } from "#src/data/ir.ts";
import { buildVeventComponent } from "./build-vevent.ts";
import {
	type AppliedEdit,
	type FieldGroup,
	mergeEdit,
	propText,
	recurrenceEdit,
	sameCsv,
	sameEnd,
	sameText,
	textOf,
} from "./ical-form.ts";
import { parseVeventToForm } from "./parse-vevent.ts";
import type { EventFormData } from "./types.ts";

const MAILTO = /^mailto:/iu;

const addressOf = (p: IrProperty): string =>
	textOf(p).replace(MAILTO, "").trim().toLowerCase();

const sameAddresses = (
	a: ReadonlyArray<string>,
	b: ReadonlyArray<string>,
): boolean => {
	const norm = (xs: ReadonlyArray<string>) =>
		xs.map((x) => x.trim().toLowerCase()).filter((x) => x !== "");
	const left = norm(a);
	const right = norm(b);
	return left.length === right.length && left.every((x, i) => x === right[i]);
};

// Attendees still on the list keep their stored property, so PARTSTAT, CN and other parameters survive
const reuseAttendees = (
	original: IrComponent,
	rebuilt: IrComponent,
): IrComponent => {
	const stored = new Map(
		original.properties
			.filter((p) => p.name === "ATTENDEE")
			.map((p) => [addressOf(p), p] as const),
	);
	return {
		...rebuilt,
		properties: rebuilt.properties.map((p) =>
			p.name === "ATTENDEE" ? (stored.get(addressOf(p)) ?? p) : p,
		),
	};
};

/**
 * Applies a submitted event form to a stored VEVENT.
 *
 * Only what the user changed is rewritten: each unchanged field keeps its stored properties verbatim, times keep the stored time form (floating, UTC or TZID), and a repeat pattern whose frequency is unchanged keeps INTERVAL, BYDAY and its other parts.
 * Absent when the submitted start does not parse.
 */
export const applyEventForm = (
	original: IrComponent,
	submitted: EventFormData,
): Option.Option<AppliedEdit> => {
	const before = parseVeventToForm(original);
	const form: EventFormData = { ...submitted, timeZone: before.timeZone };
	const uid = propText(original, "UID");

	const whenChanged =
		before.allDay !== form.allDay ||
		before.start !== form.start ||
		!sameEnd(form.allDay, form.start, before.end, form.end);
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
		{ props: ["DTSTART", "DTEND", "DURATION"], changed: whenChanged },
		...recurrence.groups,
		{
			props: ["ORGANIZER"],
			changed: !sameText(
				before.organizer.toLowerCase(),
				form.organizer.toLowerCase(),
			),
		},
		{
			props: ["ATTENDEE"],
			changed: !sameAddresses(before.attendees, form.attendees),
		},
	];

	return Option.map(
		buildVeventComponent(uid, form, recurrence.baseRule),
		(rebuilt) => ({
			component: mergeEdit(original, reuseAttendees(original, rebuilt), groups),
			dropOverrides: recurrence.dropExceptions,
		}),
	);
};
