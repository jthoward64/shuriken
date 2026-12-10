// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import { Temporal } from "temporal-polyfill";
import {
	getDtendInstant,
	getDtstartInstant,
} from "#src/data/icalendar/ir-helpers.ts";
import { isUnboundedHighFrequencyRrule } from "#src/data/icalendar/recurrence/recurrence-check.ts";
import { UTC } from "#src/data/icalendar/resolve-floating.ts";
import { extractUid as extractICalUid } from "#src/data/icalendar/uid.ts";
import type { IrComponent, IrDocument } from "#src/data/ir.ts";
import { extractUid as extractVCardUid } from "#src/data/vcard/uid.ts";
import type { EntityType } from "#src/db/drizzle/schema/index.ts";
import { type DavError, forbidden } from "#src/domain/errors.ts";
import type { CollectionRow } from "#src/services/collection/repository.ts";

/** The content components of a calendar object, which exclude VTIMEZONE */
const contentComponents = (doc: IrDocument): ReadonlyArray<IrComponent> =>
	doc.root.components.filter((c) => c.name !== "VTIMEZONE");

/** All distinct UIDs carried by a set of components */
const componentUids = (
	components: ReadonlyArray<IrComponent>,
): ReadonlySet<string> =>
	new Set(
		components.flatMap((c) => {
			const uidProp = c.properties.find((p) => p.name === "UID");
			return uidProp?.value.type === "TEXT" ? [uidProp.value.value] : [];
		}),
	);

/** RFC 5545 §3.8.2.2/§3.8.2.3: DTEND/DUE before DTSTART; UTC suffices since the order of two endpoints of one event is zone-independent */
const hasInvertedInterval = (c: IrComponent): boolean => {
	const dtstart = getDtstartInstant(c, UTC);
	const dtend = getDtendInstant(c, UTC);
	return (
		dtstart !== undefined &&
		dtend !== undefined &&
		Temporal.Instant.compare(dtend, dtstart) < 0
	);
};

/** An unbounded FREQ=SECONDLY/MINUTELY RRULE, refused at write time rather than left as a query-time DoS trigger */
const hasUnboundedDenseRrule = (c: IrComponent): boolean => {
	const rruleProp = c.properties.find((p) => p.name === "RRULE");
	return (
		rruleProp?.value.type === "RECUR" &&
		isUnboundedHighFrequencyRrule(rruleProp.value.value)
	);
};

/** The entity kind a document stores as */
export const entityTypeOf = (doc: IrDocument): EntityType =>
	doc.kind === "icalendar" ? "icalendar" : "vcard";

/** The precondition a document that is not valid object data fails (RFC 4791 §5.3.2, RFC 6352 §5.3.2) */
const invalidData = (entityType: EntityType) =>
	forbidden(
		entityType === "icalendar"
			? "CALDAV:valid-calendar-object-resource"
			: "CARDDAV:valid-address-data",
	);

/** The UID required by RFC 5545 §3.6.1 / RFC 6350 §6.7.6, which CalDAV §4.1 and CardDAV §3.1 rely on for uniqueness */
export const requireUid = (
	doc: IrDocument,
	entityType: EntityType,
): Effect.Effect<string, DavError> =>
	Option.match(
		entityType === "icalendar" ? extractICalUid(doc) : extractVCardUid(doc),
		{
			onNone: () => invalidData(entityType),
			onSome: Effect.succeed,
		},
	);

/** CalDAV semantic validation of a calendar object (RFC 4791 §4.1, §5.3.2) */
export const validateCalendarObject = (
	doc: IrDocument,
): Effect.Effect<void, DavError> => {
	const components = contentComponents(doc);
	const invalid =
		components.length === 0 ||
		componentUids(components).size > 1 ||
		components.some(hasInvertedInterval) ||
		components.some(hasUnboundedDenseRrule);
	return invalid ? invalidData("icalendar") : Effect.void;
};

/** RFC 4791 §5.2.3: a component type outside the collection's supported-calendar-component-set; an unset or empty set allows everything */
export const checkSupportedComponents = (
	collection: CollectionRow,
	doc: IrDocument,
): Effect.Effect<void, DavError> => {
	const supported = collection.supportedComponents;
	if (supported === null || supported.length === 0) {
		return Effect.void;
	}
	const allowed = new Set<string>(supported);
	return contentComponents(doc).some((c) => !allowed.has(c.name))
		? forbidden("CALDAV:supported-calendar-component")
		: Effect.void;
};

/** RFC 6638 §3.2.4.1: a scheduling object resource has both ORGANIZER and ATTENDEE */
export const isSchedulingObject = (doc: IrDocument): boolean =>
	doc.root.components.some(
		(c) =>
			(c.name === "VEVENT" || c.name === "VTODO") &&
			c.properties.some((p) => p.name === "ORGANIZER") &&
			c.properties.some((p) => p.name === "ATTENDEE"),
	);

/** RFC 6638 §3.2.3.1: the scheduling Inbox and Outbox take no PUT */
export const checkNotSchedulingCollection = (
	collection: CollectionRow,
): Effect.Effect<void, DavError> =>
	collection.collectionType === "inbox" ||
	collection.collectionType === "outbox"
		? forbidden("CALDAV:valid-calendar-object-resource")
		: Effect.void;
