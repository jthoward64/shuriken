// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Pure extraction helpers for iTIP / scheduling object resources (RFC 6638)
// ---------------------------------------------------------------------------

import { Option } from "effect";
import {
	eventTimeOf,
	type RecurrenceKey,
	recurrenceKeyOf,
} from "#src/data/icalendar/occurrences.ts";
import type { SeriesComponentName } from "#src/data/icalendar/series.ts";
import type { IrComponent, IrDocument } from "#src/data/ir.ts";
import type { AttendeeInfo, ReplyComponent, ReplyStamp } from "./types.ts";

// RFC 5545 §3.8.8.3 statcode, the first field of REQUEST-STATUS
const STATCODE = /^\d+(?:\.\d+){1,2}$/u;

/** The component kinds that can carry scheduling information (RFC 6638 §3.1) */
const isSchedulable = (comp: IrComponent): boolean =>
	comp.name === "VEVENT" || comp.name === "VTODO";

/** Every VEVENT/VTODO in an iCalendar document; empty for any other document kind */
const schedulableComponents = (doc: IrDocument): ReadonlyArray<IrComponent> =>
	doc.kind === "icalendar" ? doc.root.components.filter(isSchedulable) : [];

/** True when the document is a scheduling object resource (ORGANIZER + ATTENDEE) */
export const isSor = (doc: IrDocument): boolean =>
	schedulableComponents(doc).some(
		(comp) =>
			comp.properties.some((p) => p.name === "ORGANIZER") &&
			comp.properties.some((p) => p.name === "ATTENDEE"),
	);

/** The first ORGANIZER cal-address in the document, if any */
export const extractOrganizerCalAddress = (
	doc: IrDocument,
): string | undefined => {
	for (const comp of schedulableComponents(doc)) {
		const prop = comp.properties.find((p) => p.name === "ORGANIZER");
		if (prop?.value.type === "CAL_ADDRESS") {
			return prop.value.value;
		}
	}
	return undefined;
};

/** The first UID in the document, if any */
export const extractSorUid = (doc: IrDocument): string | undefined => {
	for (const comp of schedulableComponents(doc)) {
		const prop = comp.properties.find((p) => p.name === "UID");
		if (prop?.value.type === "TEXT") {
			return prop.value.value;
		}
	}
	return undefined;
};

/** Read SCHEDULE-AGENT off an ATTENDEE parameter list, defaulting to SERVER */
const readScheduleAgent = (
	parameters: ReadonlyArray<{ readonly name: string; readonly value: string }>,
): AttendeeInfo["scheduleAgent"] => {
	const agent = parameters.find((pa) => pa.name === "SCHEDULE-AGENT")?.value;
	if (agent === "CLIENT") {
		return "CLIENT";
	}
	return agent === "NONE" ? "NONE" : "SERVER";
};

/** SCHEDULE-AGENT on the first ORGANIZER, which decides whether the server sends an attendee's replies (RFC 6638 §3.2.2) */
export const organizerScheduleAgent = (
	doc: IrDocument,
): AttendeeInfo["scheduleAgent"] => {
	for (const comp of schedulableComponents(doc)) {
		const prop = comp.properties.find((p) => p.name === "ORGANIZER");
		if (prop) {
			return readScheduleAgent(prop.parameters);
		}
	}
	return "SERVER";
};

/** Every distinct ATTENDEE across the document, first occurrence winning */
export const extractAttendees = (
	doc: IrDocument,
): ReadonlyArray<AttendeeInfo> => {
	const seen = new Set<string>();
	const result: Array<AttendeeInfo> = [];
	for (const comp of schedulableComponents(doc)) {
		for (const prop of comp.properties) {
			if (prop.name !== "ATTENDEE" || prop.value.type !== "CAL_ADDRESS") {
				continue;
			}
			const calAddress = prop.value.value;
			if (seen.has(calAddress.toLowerCase())) {
				continue;
			}
			seen.add(calAddress.toLowerCase());
			result.push({
				calAddress,
				scheduleAgent: readScheduleAgent(prop.parameters),
				rsvp:
					prop.parameters
						.find((pa) => pa.name === "RSVP")
						?.value?.toUpperCase() === "TRUE",
				partstat:
					prop.parameters.find((pa) => pa.name === "PARTSTAT")?.value ??
					"NEEDS-ACTION",
			});
		}
	}
	return result;
};

/** The valid statcodes of a component's REQUEST-STATUS properties, in order */
const requestStatusCodes = (comp: IrComponent): ReadonlyArray<string> =>
	comp.properties.flatMap((p) => {
		if (p.name !== "REQUEST-STATUS" || p.value.type !== "STRUCTURED") {
			return [];
		}
		const code = p.value.value[0]?.[0]?.trim() ?? "";
		return STATCODE.test(code) ? [code] : [];
	});

// The instance a component names: None for the master, absent when its RECURRENCE-ID is not a date or date-time
const instanceOf = (
	comp: IrComponent,
): Option.Option<Option.Option<RecurrenceKey>> => {
	const prop = comp.properties.find((p) => p.name === "RECURRENCE-ID");
	return prop === undefined
		? Option.some(Option.none())
		: Option.map(eventTimeOf(prop), (t) => Option.some(recurrenceKeyOf(t)));
};

// SEQUENCE defaults to 0 (RFC 5545 §3.8.7.4)
const stampOf = (comp: IrComponent): ReplyStamp => {
	const sequence = comp.properties.find((p) => p.name === "SEQUENCE");
	const dtstamp = comp.properties.find((p) => p.name === "DTSTAMP");
	return {
		sequence: sequence?.value.type === "INTEGER" ? sequence.value.value : 0,
		dtstamp:
			dtstamp?.value.type === "DATE_TIME"
				? Option.some(dtstamp.value.value.toInstant())
				: Option.none(),
	};
};

/** Every attendee's answer in each VEVENT/VTODO of a REPLY; a component whose RECURRENCE-ID cannot be read is skipped */
export const replyComponents = (
	doc: IrDocument,
): ReadonlyArray<ReplyComponent> =>
	schedulableComponents(doc).flatMap((comp) => {
		const name: SeriesComponentName =
			comp.name === "VTODO" ? "VTODO" : "VEVENT";
		const requestStatus = requestStatusCodes(comp);
		const stamp = stampOf(comp);
		return Option.match(instanceOf(comp), {
			onNone: (): ReadonlyArray<ReplyComponent> => [],
			onSome: (recurrenceId) =>
				comp.properties.flatMap((prop) =>
					prop.name === "ATTENDEE" && prop.value.type === "CAL_ADDRESS"
						? [
								{
									name,
									attendee: prop.value.value.toLowerCase(),
									reply: {
										partstat:
											prop.parameters.find((pa) => pa.name === "PARTSTAT")
												?.value ?? "NEEDS-ACTION",
										requestStatus,
									},
									recurrenceId,
									stamp,
								},
							]
						: [],
				),
		});
	});

/** Read the VCALENDAR METHOD value (e.g. "REQUEST"/"REPLY"/"CANCEL"), if any */
export const getMethod = (doc: IrDocument): string | undefined => {
	if (doc.kind !== "icalendar") {
		return undefined;
	}
	const prop = doc.root.properties.find((p) => p.name === "METHOD");
	return prop?.value.type === "TEXT" ? prop.value.value : undefined;
};

export { isSchedulable };
