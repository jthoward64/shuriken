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
} from "./ical-form.ts";
import type { EventFormData } from "./types.ts";
import { emptyEventForm } from "./types.ts";

const withoutMailto = (raw: string): string =>
	raw.toLowerCase().startsWith("mailto:") ? raw.slice("mailto:".length) : raw;

const prop = (c: IrComponent, name: string): IrProperty | undefined =>
	c.properties.find((p) => p.name === name);

const categoriesOf = (c: IrComponent): string =>
	c.properties
		.filter((p) => p.name === "CATEGORIES")
		.flatMap((p) =>
			p.value.type === "TEXT_LIST" ? p.value.value : [textOf(p)],
		)
		.join(", ");

/** The form's view of a VEVENT; the edit service keeps every property the form does not show */
export const parseVeventToForm = (vevent: IrComponent): EventFormData => {
	const dtstart = prop(vevent, "DTSTART");
	const dtend = prop(vevent, "DTEND");
	return {
		...emptyEventForm,
		summary: propText(vevent, "SUMMARY"),
		description: propText(vevent, "DESCRIPTION"),
		location: propText(vevent, "LOCATION"),
		categoriesCsv: categoriesOf(vevent),
		allDay: dtstart !== undefined && isAllDayProp(dtstart),
		start: dtstart === undefined ? "" : isoForProp(dtstart),
		end:
			dtend === undefined
				? endFromDuration(dtstart, prop(vevent, "DURATION"))
				: isoForProp(dtend),
		timeZone: dtstart === undefined ? "" : timeFormOf(dtstart),
		...parseRecurrence(prop(vevent, "RRULE"), dtstart),
		attendees: vevent.properties
			.filter((p) => p.name === "ATTENDEE")
			.map((p) => withoutMailto(textOf(p)))
			.filter((a) => a !== ""),
		organizer: withoutMailto(propText(vevent, "ORGANIZER")),
	};
};
