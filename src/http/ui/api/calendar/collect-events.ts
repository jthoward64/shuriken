// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Effect, Match, Option } from "effect";
import { Temporal } from "temporal-polyfill";
import { resolveCalendarZone } from "#src/data/icalendar/calendar-zone.ts";
import {
	type EventTime,
	type ExpansionQuery,
	expandSeries,
	type Occurrence,
	type RecurrenceKey,
} from "#src/data/icalendar/occurrences.ts";
import type { ResolutionZone } from "#src/data/icalendar/resolve-floating.ts";
import { seriesOf } from "#src/data/icalendar/series.ts";
import type { IrComponent } from "#src/data/ir.ts";
import type { ShareLinkVisibility } from "#src/db/drizzle/schema/index.ts";
import type {
	DatabaseError,
	DavError,
	InternalError,
} from "#src/domain/errors.ts";
import {
	type CollectionId,
	EntityId,
	InstanceId,
	type UuidString,
} from "#src/domain/ids.ts";
import { parseVeventToForm } from "#src/services/cal-edit/parse-vevent.ts";
import { CalIndexRepository } from "#src/services/cal-index/index.ts";
import { CollectionRepository } from "#src/services/collection/index.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import {
	InstanceRepository,
	type InstanceRow,
} from "#src/services/instance/repository.ts";
import {
	BUSY_SUMMARY,
	stripsPrivateFields,
	stripsTitle,
} from "#src/services/share-link/visibility-policy.ts";

// ---------------------------------------------------------------------------
// The single data path behind the FullCalendar JSON feed, the no-JS event list
// and the embed widget. Candidates are narrowed in SQL by findOverlappingRange
// (a superset), then each calendar object is expanded server-side into the
// occurrences that overlap the window, honoring EXDATE, RDATE and overrides.
// ---------------------------------------------------------------------------

/** One occurrence of a VEVENT, engine-agnostic */
export interface CalendarEventView {
	/** Unique per occurrence */
	readonly id: string;
	readonly instanceId: string;
	/** The slot this occurrence fills, for occurrences and overrides of a series */
	readonly recurrenceId: Option.Option<RecurrenceKey>;
	readonly title: string;
	readonly start: EventTime;
	readonly end: Option.Option<EventTime>;
	/** The series' verbatim RRULE value, also set on its overrides */
	readonly rruleRaw: Option.Option<string>;
	readonly description: string;
	readonly location: string;
	readonly categoriesCsv: string;
}

/** True for an all-day occurrence */
export const isAllDay = (ev: CalendarEventView): boolean =>
	ev.start.kind === "date";

/** True when the occurrence belongs to a recurring series */
export const isRecurring = (ev: CalendarEventView): boolean =>
	Option.isSome(ev.recurrenceId) || Option.isSome(ev.rruleRaw);

/** Apply a share-link's visibility rule to a projected event view — used by
 * the public embed widget's JSON event feed (see http/embed/events.ts). Same
 * policy as the ICS feed (feed/render.ts), applied to this narrower
 * projection: `limited` strips description/location, `free_busy` additionally
 * replaces the title with {@link BUSY_SUMMARY}. */
export const applyVisibilityToEventView = (
	ev: CalendarEventView,
	visibility: ShareLinkVisibility,
): CalendarEventView => {
	if (!stripsPrivateFields(visibility)) {
		return ev;
	}
	return {
		...ev,
		description: "",
		location: "",
		title: stripsTitle(visibility) ? BUSY_SUMMARY : ev.title,
	};
};

// The RRULE straight from the IR so INTERVAL/BYDAY/BYMONTHDAY etc. survive verbatim
const rawRrule = (vevent: IrComponent): Option.Option<string> => {
	const rule = vevent.properties.find((p) => p.name === "RRULE")?.value;
	return rule?.type === "RECUR" ? Option.some(rule.value) : Option.none();
};

const toEventView = (
	inst: InstanceRow,
	occ: Occurrence,
	seriesRule: Option.Option<string>,
): CalendarEventView => {
	const form = parseVeventToForm(occ.component);
	const id = Option.match(occ.recurrenceId, {
		onNone: () => inst.id,
		onSome: (key) => `${inst.id}:${key}`,
	});
	return {
		id,
		instanceId: inst.id,
		recurrenceId: occ.recurrenceId,
		title: form.summary || "(no title)",
		start: occ.start,
		end: occ.end,
		rruleRaw: seriesRule,
		description: form.description,
		location: form.location,
		categoriesCsv: form.categoriesCsv,
	};
};

// Expand one calendar object into its occurrences in the window
const viewsForTree = (
	inst: InstanceRow,
	tree: IrComponent,
	query: ExpansionQuery,
): ReadonlyArray<CalendarEventView> => {
	const seriesRule = Option.flatMap(seriesOf(tree, "VEVENT").master, rawRrule);
	return expandSeries(tree, "VEVENT", query).map((occ) =>
		toEventView(inst, occ, seriesRule),
	);
};

const HOURS_PER_DAY = 24;
const MAX_WINDOW_DAYS = 400;
const DEFAULT_WINDOW_DAYS = 366;
// Instant arithmetic only takes exact units, so days are written as hours
const MAX_WINDOW = Temporal.Duration.from({
	hours: MAX_WINDOW_DAYS * HOURS_PER_DAY,
});
const DEFAULT_WINDOW = Temporal.Duration.from({
	hours: DEFAULT_WINDOW_DAYS * HOURS_PER_DAY,
});

/** A finite expansion window: a missing bound defaults to a year from the other (or from now), and the span is capped at 400 days */
export const expansionWindow = (
	start: Temporal.Instant | null,
	end: Temporal.Instant | null,
): { readonly start: Temporal.Instant; readonly end: Temporal.Instant } => {
	const from = start ?? end?.subtract(DEFAULT_WINDOW) ?? Temporal.Now.instant();
	const to = end ?? from.add(DEFAULT_WINDOW);
	const cap = from.add(MAX_WINDOW);
	return {
		start: from,
		end: Temporal.Instant.compare(to, cap) > 0 ? cap : to,
	};
};

/** Load the given instances' component trees and expand each into the occurrences overlapping the window */
export const collectCalendarEventsForInstances = (
	instances: ReadonlyArray<InstanceRow>,
	query: ExpansionQuery,
): Effect.Effect<
	ReadonlyArray<CalendarEventView>,
	DavError | DatabaseError | InternalError,
	ComponentRepository
> =>
	Effect.gen(function* () {
		const componentRepo = yield* ComponentRepository;

		// Batch-load every instance's component tree in 3 queries total instead
		// of 3 per instance.
		const trees = yield* componentRepo.loadTreesByIds(
			instances.map((inst) => EntityId(inst.entityId)),
			"icalendar",
		);

		return instances.flatMap((inst) => {
			const tree = trees.get(EntityId(inst.entityId));
			return tree === undefined ? [] : viewsForTree(inst, tree, query);
		});
	});

/** The zone a collection's floating and all-day events are read in */
export const collectionZone = (
	collectionId: CollectionId,
): Effect.Effect<ResolutionZone, DatabaseError, CollectionRepository> =>
	Effect.gen(function* () {
		const collRepo = yield* CollectionRepository;
		const collOpt = yield* collRepo.findById(collectionId);
		return resolveCalendarZone({
			collectionTzid: Option.getOrUndefined(collOpt)?.timezoneTzid,
		});
	});

export const collectCalendarEvents = (
	collectionId: CollectionId,
	rangeStart: Temporal.Instant | null,
	rangeEnd: Temporal.Instant | null,
): Effect.Effect<
	ReadonlyArray<CalendarEventView>,
	DavError | DatabaseError | InternalError,
	| CalIndexRepository
	| ComponentRepository
	| InstanceRepository
	| CollectionRepository
> =>
	Effect.gen(function* () {
		const instRepo = yield* InstanceRepository;
		const calIdx = yield* CalIndexRepository;

		// The index pins all-day starts to UTC midnight, so the pre-filter needs
		// the calendar's own zone to stay a superset (RFC 4791 5.2.2)
		const zone = yield* collectionZone(collectionId);
		const window = expansionWindow(rangeStart, rangeEnd);

		const candidateIds = yield* calIdx.findOverlappingRange(
			collectionId,
			"VEVENT",
			{ start: window.start, end: window.end, zone },
		);
		const instances = yield* instRepo.findByIds(
			candidateIds.map((id) => InstanceId(id as UuidString)),
		);
		return yield* collectCalendarEventsForInstances(instances, {
			start: window.start,
			end: window.end,
			zone,
		});
	});

// ---------------------------------------------------------------------------
// FullCalendar mapping
// ---------------------------------------------------------------------------

/** FullCalendar event JSON. Occurrences are expanded server-side, so every event has a concrete start. */
export interface FullCalendarEvent {
	readonly id: string;
	readonly title: string;
	readonly allDay: boolean;
	readonly start: string;
	readonly end: string | null;
	readonly extendedProps: {
		readonly instanceId: string;
		/** The occurrence's slot within its series, or null for a one-off event */
		readonly recurrenceId: string | null;
		readonly recurring: boolean;
		readonly description: string;
		readonly location: string;
		readonly categoriesCsv: string;
		/** False for a free-busy-only event, whose details are redacted */
		readonly readable: boolean;
		/** Whether the viewer may edit the event; the server still enforces it */
		readonly writable: boolean;
	};
}

/** What the viewer may do with an event, from their privileges on it */
export interface EventAccess {
	readonly readable: boolean;
	readonly writable: boolean;
}

/** Access from an expanded privilege set (see AclService.currentUserPrivileges) */
export const eventAccessOf = (
	privileges: ReadonlyArray<string>,
): EventAccess => ({
	readable: privileges.includes("DAV:read"),
	writable: privileges.includes("DAV:write-content"),
});

/** ISO form FullCalendar reads: DATE and floating values carry no offset (shown as wall time), zoned values carry theirs (converted to the viewer's zone) */
export const fullCalendarTime = (t: EventTime): string =>
	Match.value(t).pipe(
		Match.discriminatorsExhaustive("kind")({
			date: (d) => d.value.toString(),
			floating: (f) => f.value.toString({ smallestUnit: "second" }),
			zoned: (z) =>
				z.value.toString({ smallestUnit: "second", timeZoneName: "never" }),
		}),
	);

export const toFullCalendarEvent = (
	ev: CalendarEventView,
	access: EventAccess,
): FullCalendarEvent => {
	const end = Option.getOrNull(Option.map(ev.end, fullCalendarTime));
	const recurrenceId = Option.getOrNull(ev.recurrenceId);
	return {
		id: ev.id,
		title: ev.title,
		allDay: isAllDay(ev),
		start: fullCalendarTime(ev.start),
		end,
		extendedProps: {
			instanceId: ev.instanceId,
			recurrenceId,
			recurring: isRecurring(ev),
			description: ev.description,
			location: ev.location,
			categoriesCsv: ev.categoriesCsv,
			readable: access.readable,
			writable: access.writable,
		},
	};
};
