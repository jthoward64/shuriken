// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// EventFormData — UI fields for a calendar event form. `build-vevent.ts`
// converts to an IrComponent VEVENT; `parse-vevent.ts` does the inverse for
// pre-populating the edit page. Round-trip is lossy for properties not
// listed here (ATTENDEE, ORGANIZER, ALARM, …) — those are preserved on edit
// by `service.live.ts` merging unknown properties from the existing tree.
// ---------------------------------------------------------------------------

export type RecurrenceFreq = "" | "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

export interface EventFormData {
	readonly summary: string;
	readonly description: string;
	readonly location: string;
	readonly categoriesCsv: string;
	/** When true, DTSTART/DTEND are date-only (VALUE=DATE). */
	readonly allDay: boolean;
	/**
	 * ISO 8601 — `YYYY-MM-DD` when allDay, otherwise `YYYY-MM-DDTHH:mm`
	 * (local time, no timezone suffix; consumers attach VTIMEZONE / Z).
	 */
	readonly start: string;
	readonly end: string;
	/** How times are written: "" floating, "UTC", or the TZID the stored item uses. Not user-editable; an edit keeps the stored form */
	readonly timeZone: string;
	/** Empty string = no recurrence. */
	readonly recurrenceFreq: RecurrenceFreq;
	/** Optional positive integer; empty string = unbounded. */
	readonly recurrenceCount: string;
	/** Optional ISO date; empty string = unbounded. */
	readonly recurrenceUntil: string;
	/**
	 * Attendee email addresses (one per array entry). Non-local addresses
	 * trigger an iMIP REQUEST/CANCEL message via MailerService when the
	 * event is created or modified. Empty array = no scheduling.
	 */
	readonly attendees: ReadonlyArray<string>;
	/** Optional ORGANIZER address override; defaults to the calendar owner. */
	readonly organizer: string;
}

export const emptyEventForm: EventFormData = {
	summary: "",
	description: "",
	location: "",
	categoriesCsv: "",
	allDay: false,
	start: "",
	timeZone: "",
	end: "",
	recurrenceFreq: "",
	recurrenceCount: "",
	recurrenceUntil: "",
	attendees: [],
	organizer: "",
};
