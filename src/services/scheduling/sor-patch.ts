// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Pure edits applied to a stored scheduling object resource (RFC 6638 §4)
// ---------------------------------------------------------------------------

import { Option } from "effect";
import type { IrComponent, IrProperty } from "#src/data/ir.ts";
import { irEquals } from "./ir-equal.ts";
import { isSchedulable } from "./itip-extract.ts";
import type { AttendeeReply } from "./types.ts";

/** SCHEDULE-STATUS delivery codes per RFC 6638 §3.2.9 */
export const SCHED_STATUS_PENDING = "1.0";
export const SCHED_STATUS_SENT = "1.1";
export const SCHED_STATUS_DELIVERED = "1.2";
export const SCHED_STATUS_FAILED = "5.1";
// No way to send the message, such as a sender without an Inbox
export const SCHED_STATUS_NO_ROUTE = "5.2";

/** SCHEDULE-STATUS recorded from a REPLY carrying no REQUEST-STATUS (RFC 6638 §4.2) */
export const SCHED_STATUS_REPLY = "2.0";

/** Map the schedulable child components of a root, leaving others untouched */
const mapSchedulable = (
	root: IrComponent,
	f: (comp: IrComponent) => IrComponent,
): IrComponent => ({
	...root,
	components: root.components.map((comp) =>
		isSchedulable(comp) ? f(comp) : comp,
	),
});

/** Replace a named parameter on a property, dropping any previous copies */
const withParameter = (
	prop: IrProperty,
	name: string,
	value: string,
): IrProperty => ({
	...prop,
	parameters: [
		...prop.parameters.filter((pa) => pa.name !== name),
		{ name, value },
	],
});

const isAttendee = (p: IrProperty, attendee: string): boolean =>
	p.name === "ATTENDEE" &&
	p.value.type === "CAL_ADDRESS" &&
	p.value.value.toLowerCase() === attendee;

/**
 * Apply one attendee's REPLY to one component of a scheduling object resource
 * (RFC 6638 §4.2): their PARTSTAT becomes the replied value and their
 * SCHEDULE-STATUS the reply's REQUEST-STATUS codes, or "2.0" when it carried
 * none. Absent when `attendee` (lowercased) is not on the component.
 */
export const applyReplyToComponent = (
	comp: IrComponent,
	attendee: string,
	reply: AttendeeReply,
): Option.Option<IrComponent> =>
	comp.properties.some((p) => isAttendee(p, attendee))
		? Option.some({
				...comp,
				properties: comp.properties.map((p) =>
					isAttendee(p, attendee)
						? withParameter(
								withParameter(p, "PARTSTAT", reply.partstat),
								"SCHEDULE-STATUS",
								reply.requestStatus.length > 0
									? reply.requestStatus.join(",")
									: SCHED_STATUS_REPLY,
							)
						: p,
				),
			})
		: Option.none();

/** Set STATUS:CANCELLED on every VEVENT/VTODO (RFC 6638 §4.1 cancellation) */
export const setStatusCancelled = (root: IrComponent): IrComponent =>
	mapSchedulable(root, (comp) => ({
		...comp,
		properties: [
			...comp.properties.filter((p) => p.name !== "STATUS"),
			{
				name: "STATUS",
				parameters: [],
				value: { type: "TEXT" as const, value: "CANCELLED" },
				isKnown: true,
			},
		],
	}));

/** Set SCHEDULE-STATUS on the ATTENDEE or ORGANIZER with this cal-address; absent when the object names no such property */
export const applyScheduleStatus = (
	root: IrComponent,
	property: "ATTENDEE" | "ORGANIZER",
	calAddress: string,
	status: string,
): Option.Option<IrComponent> => {
	const matches = (p: IrProperty): boolean =>
		p.name === property &&
		p.value.type === "CAL_ADDRESS" &&
		p.value.value.toLowerCase() === calAddress.toLowerCase();
	const present = root.components.some(
		(c) => isSchedulable(c) && c.properties.some(matches),
	);
	return present
		? Option.some(
				mapSchedulable(root, (comp) => ({
					...comp,
					properties: comp.properties.map((p) =>
						matches(p) ? withParameter(p, "SCHEDULE-STATUS", status) : p,
					),
				})),
			)
		: Option.none();
};

/**
 * Canonicalize an iCalendar tree for Schedule-Tag change detection: drop the
 * volatile/per-user bits that don't constitute a "consequential" scheduling
 * change — ATTENDEE PARTSTAT and SCHEDULE-STATUS parameters (participation
 * status) and the DTSTAMP property (re-stamped on every iTIP message). Two
 * trees with the same canonical form differ only in participation status.
 */
const canonicalizeForTag = (comp: IrComponent): IrComponent => {
	if (!isSchedulable(comp)) {
		return { ...comp, components: comp.components.map(canonicalizeForTag) };
	}
	return {
		...comp,
		properties: comp.properties
			.filter((p) => p.name !== "DTSTAMP")
			.map((p) =>
				p.name === "ATTENDEE"
					? {
							...p,
							parameters: p.parameters.filter(
								(pa) => pa.name !== "PARTSTAT" && pa.name !== "SCHEDULE-STATUS",
							),
						}
					: p,
			),
		components: comp.components.map(canonicalizeForTag),
	};
};

/**
 * RFC 6638 §3.2.10 Attendee rule 2: an Organizer update that "only specifies
 * changes in the participation status of Attendees" MUST NOT change the
 * Attendee's Schedule-Tag. True when the two trees are identical apart from
 * ATTENDEE PARTSTAT/SCHEDULE-STATUS (and DTSTAMP).
 */
export const isPartstatOnlyChange = (
	prevRoot: IrComponent,
	nextRoot: IrComponent,
): boolean =>
	irEquals(prevRoot.properties, nextRoot.properties) &&
	irEquals(
		prevRoot.components.map(canonicalizeForTag),
		nextRoot.components.map(canonicalizeForTag),
	);
