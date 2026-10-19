// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Option } from "effect";
import type { IrComponent, IrProperty } from "#src/data/ir.ts";
import {
	buildDateProp,
	buildRuleValue,
	ruleProp,
	textProp,
} from "./ical-form.ts";
import type { EventFormData } from "./types.ts";

// ---------------------------------------------------------------------------
// buildVeventComponent — pure form → VEVENT IR mapper.
//
// Times are written in the form's `timeZone`: floating for a new event (the
// server's storage stance), or the stored item's own UTC/TZID form on edit.
// UNTIL follows DTSTART's form (RFC 5545 section 3.3.10).
// ---------------------------------------------------------------------------

/** Builds a VEVENT from the form, absent when DTSTART does not parse; `baseRule` keeps a stored RRULE's other parts */
export const buildVeventComponent = (
	uid: string,
	form: EventFormData,
	baseRule: Option.Option<string> = Option.none(),
): Option.Option<IrComponent> =>
	Option.map(
		buildDateProp("DTSTART", form.start, form.allDay, form.timeZone),
		(dtstart) => assembleVevent(uid, form, dtstart, baseRule),
	);

/** A newly invited attendee */
export const attendeeProp = (address: string): IrProperty => ({
	name: "ATTENDEE",
	parameters: [
		{ name: "ROLE", value: "REQ-PARTICIPANT" },
		{ name: "PARTSTAT", value: "NEEDS-ACTION" },
		{ name: "RSVP", value: "TRUE" },
	],
	value: { type: "CAL_ADDRESS", value: `mailto:${address}` },
	isKnown: true,
});

/** Assembles the VEVENT body once DTSTART has been accepted. */
const assembleVevent = (
	uid: string,
	form: EventFormData,
	dtstart: IrProperty,
	baseRule: Option.Option<string>,
): IrComponent => {
	const props: Array<IrProperty> = [
		textProp("UID", uid),
		textProp("SUMMARY", form.summary),
		dtstart,
	];
	props.push(
		...Option.toArray(
			buildDateProp("DTEND", form.end, form.allDay, form.timeZone),
		),
	);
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
	if (form.organizer !== "") {
		props.push({
			name: "ORGANIZER",
			parameters: [],
			value: { type: "CAL_ADDRESS", value: `mailto:${form.organizer}` },
			isKnown: true,
		});
	}
	props.push(
		...form.attendees
			.map((a) => a.trim())
			.filter((a) => a !== "")
			.map(attendeeProp),
	);
	props.push(
		...Option.toArray(
			Option.map(buildRuleValue(form, dtstart, baseRule), ruleProp),
		),
	);

	return {
		name: "VEVENT",
		properties: props,
		components: [],
	};
};
