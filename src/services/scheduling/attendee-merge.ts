// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Option } from "effect";
import {
	eventTimeOf,
	occurrenceAt,
	recurrenceKeyOf,
} from "#src/data/icalendar/occurrences.ts";
import { deriveOverride } from "#src/data/icalendar/override.ts";
import type { ResolutionZone } from "#src/data/icalendar/resolve-floating.ts";
import {
	replaceComponent,
	type SeriesComponentName,
} from "#src/data/icalendar/series.ts";
import type { IrComponent, IrProperty } from "#src/data/ir.ts";
import { changedIn, identityOf, masterIdentity } from "./component-diff.ts";
import { isSchedulable } from "./itip-extract.ts";
import { setStatusCancelled } from "./sor-patch.ts";

/** Properties whose change reschedules a component, resetting PARTSTAT (RFC 6638 §3.2.8) */
const RESCHEDULING: ReadonlySet<string> = new Set([
	"DTSTART",
	"DTEND",
	"DURATION",
	"DUE",
	"RRULE",
	"RDATE",
	"EXDATE",
]);

/** Properties an attendee owns on their copy (RFC 6638 §3.2.2.1); their VALARMs are kept the same way */
const ATTENDEE_OWNED: ReadonlySet<string> = new Set([
	"TRANSP",
	"PERCENT-COMPLETE",
	"COMPLETED",
]);

const isRecipient = (p: IrProperty, recipient: string): boolean =>
	p.name === "ATTENDEE" &&
	p.value.type === "CAL_ADDRESS" &&
	p.value.value.toLowerCase() === recipient.toLowerCase();

const partstatOf = (c: IrComponent, recipient: string): Option.Option<string> =>
	Option.fromNullishOr(
		c.properties
			.find((p) => isRecipient(p, recipient))
			?.parameters.find((pa) => pa.name === "PARTSTAT")?.value,
	);

const withPartstat = (p: IrProperty, partstat: string): IrProperty => ({
	...p,
	parameters: [
		...p.parameters.filter((pa) => pa.name !== "PARTSTAT"),
		{ name: "PARTSTAT", value: partstat },
	],
});

/** The organizer's component carrying the recipient's own data from their copy of it: PARTSTAT unless rescheduled, TRANSP and the like, and their VALARMs */
const keepAttendeeData = (
	incoming: IrComponent,
	mine: IrComponent,
	recipient: string,
): IrComponent => {
	const partstat = changedIn(mine, incoming, RESCHEDULING)
		? Option.none<string>()
		: partstatOf(mine, recipient);
	return {
		...incoming,
		properties: [
			...incoming.properties
				.filter((p) => !ATTENDEE_OWNED.has(p.name))
				.map((p) =>
					isRecipient(p, recipient)
						? Option.match(partstat, {
								onNone: () => p,
								onSome: (ps) => withPartstat(p, ps),
							})
						: p,
				),
			...mine.properties.filter((p) => ATTENDEE_OWNED.has(p.name)),
		],
		components: [
			...incoming.components.filter((c) => c.name !== "VALARM"),
			...mine.components.filter((c) => c.name === "VALARM"),
		],
	};
};

const tzidOf = (c: IrComponent): string | undefined => {
	const p = c.properties.find((pp) => pp.name === "TZID");
	return p?.value.type === "TEXT" ? p.value.value : undefined;
};

/** Every VTIMEZONE either side defines, the organizer's winning a shared TZID */
const timezones = (
	stored: IrComponent,
	incoming: IrComponent,
): ReadonlyArray<IrComponent> => {
	const sent = incoming.components.filter((c) => c.name === "VTIMEZONE");
	const sentIds = new Set(sent.map(tzidOf));
	return [
		...sent,
		...stored.components.filter(
			(c) => c.name === "VTIMEZONE" && !sentIds.has(tzidOf(c)),
		),
	];
};

/**
 * The recipient's copy updated by an organizer's REQUEST (RFC 6638 §4.1). Each
 * component the organizer sent replaces the recipient's version of it, keeping
 * the recipient's own data. A REQUEST without the master updates only the
 * occurrences it carries; one with the master is the organizer's whole view,
 * so stored overrides it no longer sends are dropped.
 */
export const mergeOrganizerUpdate = (
	stored: IrComponent,
	incoming: IrComponent,
	recipient: string,
): IrComponent => {
	const mine = new Map(
		stored.components.filter(isSchedulable).map((c) => [identityOf(c), c]),
	);
	const updated = incoming.components.filter(isSchedulable).map((c) =>
		Option.match(
			Option.fromNullishOr(
				mine.get(identityOf(c)) ?? mine.get(masterIdentity(c.name)),
			),
			{
				onNone: () => c,
				onSome: (m) => keepAttendeeData(c, m, recipient),
			},
		),
	);
	const sentIds = new Set(updated.map(identityOf));
	const sentMaster = updated.some(
		(c) => identityOf(c) === masterIdentity(c.name),
	);
	const kept = sentMaster
		? []
		: stored.components.filter(
				(c) => isSchedulable(c) && !sentIds.has(identityOf(c)),
			);
	return {
		...incoming,
		components: [...timezones(stored, incoming), ...kept, ...updated],
	};
};

const cancelled = (c: IrComponent): IrComponent => ({
	...c,
	properties: [
		...c.properties.filter((p) => p.name !== "STATUS"),
		{
			name: "STATUS",
			parameters: [],
			value: { type: "TEXT", value: "CANCELLED" },
			isKnown: true,
		},
	],
});

const seriesName = (name: string): Option.Option<SeriesComponentName> =>
	name === "VEVENT" || name === "VTODO" ? Option.some(name) : Option.none();

/** `root` with the occurrence a CANCEL component names marked cancelled: its override, or a new one derived from the master */
const cancelOccurrence = (
	root: IrComponent,
	cancel: IrComponent,
	zone: ResolutionZone,
): IrComponent => {
	const key = Option.map(
		Option.flatMap(
			Option.fromNullishOr(
				cancel.properties.find((p) => p.name === "RECURRENCE-ID"),
			),
			eventTimeOf,
		),
		recurrenceKeyOf,
	);
	return Option.getOrElse(
		Option.map(
			Option.flatMap(
				Option.all({ k: key, name: seriesName(cancel.name) }),
				({ k, name }) =>
					Option.map(occurrenceAt(root, name, k, zone), (occurrence) => ({
						occurrence,
						name,
					})),
			),
			({ occurrence, name }) =>
				occurrence.kind === "override"
					? replaceComponent(
							root,
							occurrence.component,
							cancelled(occurrence.component),
						)
					: Option.getOrElse(
							Option.map(
								Option.fromNullishOr(
									root.components.find(
										(c) => identityOf(c) === masterIdentity(name),
									),
								),
								(master) => ({
									...root,
									components: [
										...root.components,
										cancelled(deriveOverride(master, occurrence)),
									],
								}),
							),
							() => root,
						),
		),
		() => root,
	);
};

/**
 * The recipient's copy after an organizer's CANCEL (RFC 6638 §4.1, RFC 5546
 * §3.2.5): the whole object when the CANCEL names the master, otherwise only
 * the occurrences it names.
 */
export const cancelInstances = (
	stored: IrComponent,
	cancel: IrComponent,
	zone: ResolutionZone,
): IrComponent => {
	const parts = cancel.components.filter(isSchedulable);
	return parts.some((c) => identityOf(c) === masterIdentity(c.name))
		? setStatusCancelled(stored)
		: parts.reduce((root, c) => cancelOccurrence(root, c, zone), stored);
};
