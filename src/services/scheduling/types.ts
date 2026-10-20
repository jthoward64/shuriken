// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Scheduling types — RFC 6638 (CalDAV Scheduling Extensions)
// ---------------------------------------------------------------------------

import type { InferSelectModel } from "drizzle-orm";
import type { Option } from "effect";
import type { Temporal } from "temporal-polyfill";
import type { RecurrenceKey } from "#src/data/icalendar/occurrences.ts";
import type { SeriesComponentName } from "#src/data/icalendar/series.ts";
import type {
	davScheduleMessage,
	ScheduleMethod,
} from "#src/db/drizzle/schema/index.ts";
import type { CollectionId, EntityId, PrincipalId } from "#src/domain/ids.ts";

export type ScheduleMessageRow = InferSelectModel<typeof davScheduleMessage>;

// ---------------------------------------------------------------------------
// SchedulingRole — the role the acting principal plays in the event
// ---------------------------------------------------------------------------

export type SchedulingRole = "organizer" | "attendee" | "unrelated";

// ---------------------------------------------------------------------------
// AttendeeInfo — parsed attendee entry from an iTIP component
// ---------------------------------------------------------------------------

export interface AttendeeInfo {
	readonly calAddress: string; // full "mailto:..." URI
	readonly scheduleAgent: "SERVER" | "CLIENT" | "NONE";
	readonly rsvp: boolean;
	readonly partstat: string;
}

/** An attendee's answer in an iTIP REPLY: its PARTSTAT and the statcodes of its component's REQUEST-STATUS lines */
export interface AttendeeReply {
	readonly partstat: string;
	readonly requestStatus: ReadonlyArray<string>;
}

// ---------------------------------------------------------------------------
// NewScheduleMessage — input for inserting a dav_schedule_message row
// ---------------------------------------------------------------------------

export interface NewScheduleMessage {
	readonly collectionId: CollectionId; // inbox collection id
	readonly entityId: EntityId; // source SOR entity — for iMIP reconstruction
	readonly sender: string; // organizer cal-address
	readonly recipient: string; // external attendee cal-address
	readonly method: ScheduleMethod;
	readonly principalId?: PrincipalId; // acting principal (for audit)
}

/** The SEQUENCE and DTSTAMP of one REPLY component (RFC 5546 §2.1.5); DTSTAMP absent when the sender omitted it */
export interface ReplyStamp {
	readonly sequence: number;
	readonly dtstamp: Option.Option<Temporal.Instant>;
}

/** The attendee and instance of an organizer's object a reply's ordering is tracked for */
export interface ReplyStateKey {
	readonly entityId: EntityId;
	// Lowercased cal-address
	readonly attendee: string;
	// None for the master
	readonly recurrenceKey: Option.Option<RecurrenceKey>;
}

/** One attendee's answer in one component of a REPLY: the instance it answers and its ordering stamp */
export interface ReplyComponent {
	readonly name: SeriesComponentName;
	// Lowercased cal-address
	readonly attendee: string;
	readonly reply: AttendeeReply;
	// None for the master
	readonly recurrenceId: Option.Option<RecurrenceKey>;
	readonly stamp: ReplyStamp;
}
