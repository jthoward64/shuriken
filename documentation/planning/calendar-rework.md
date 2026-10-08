<!-- SPDX-License-Identifier: GPL-3.0-or-later -->

# Calendar and tasks rework

Three projects, done in order. Each one ships on its own.

| | Project | Depends on |
|-|-|-|
| A | Recurrence foundation: correct reads, lossless saves (done, branch `calendar-recurrence-foundation`) | - |
| B | UI rework: linkify, detail pane, edit form, tasks parity (done, same branch) | A |
| C | Recurrence editing: this / this-and-future / all | A, B |

## Decisions already made

- Hovering shows the compact card. Clicking opens a read-only detail pane with an Edit button. The no-JS path is a standalone detail page.
- Calendar page: the detail pane is a right-hand overlay drawer, so the grid keeps its full width. Tasks page: the same overlay pane as contacts.
- Linkify http(s) URLs and email addresses (including attendee and organizer addresses). Do it server-side by splitting text into text and `<a>` nodes; never inject HTML.
- Edit form: `DateRangeField` for start and end (presets hidden), `TagCombobox` for categories, an attendee picker that suggests contacts, and collapsible sections for less-used fields.
- Show a recurring-event icon on the calendar grid.
- Tasks get the same treatment as events, sharing the same components.
- Time zones: an edit keeps the time form it found (`TZID`, UTC or floating). New events stay floating. This matches Nextcloud and SOGo, and nothing gets converted.

## A. Recurrence foundation

### Problems

1. The UI save path rewrites the whole object as one component. It drops override components (`RECURRENCE-ID`), `VTIMEZONE`s and anything else in the `VCALENDAR`.
2. Every UI path takes the first `VEVENT`/`VTODO` as "the" event. If the file lists an override first, that override is treated as the series.
3. The FullCalendar feed sends only `DTSTART` and `RRULE`, and the rrule plugin expands them in the browser. `EXDATE`, `RDATE` and overrides are ignored. Recurring shared events vanish after their first occurrence, because `filterViewsByRange` only looks at the first occurrence.
4. A zoned `DTSTART` is cut down to its wall-clock time and saved as floating, so `15:00Z` becomes "15:00 local".
5. A save rewrites every property the form owns, even ones the user didn't touch:
   - `RRULE` keeps only `FREQ`/`COUNT`/`UNTIL` (`INTERVAL`, `BYDAY` and the rest are lost).
   - `ATTENDEE` gets reset to `PARTSTAT=NEEDS-ACTION` and loses `CN` and other params.
   - `ORGANIZER` params are lost.
   - `DURATION` and `DTEND` can end up together on one component.
6. "Repeat until" is a date, but a timed series writes it as `T000000`, which drops the final day's occurrence. When the original `UNTIL` is in UTC, parsing reads its date part directly, which can be off by one day. Tasks also write a UTC `UNTIL` for a floating start.
7. The recurrence engine handed `EXDATE`s to rrule-temporal, which let `COUNT` skip past them. RFC 5545 3.8.5.1 counts the rule's own instances. This also affected `calendar-query`.

### Design

**Series helpers** (`src/data/icalendar/series.ts`, pure):
- `seriesOf(root, name)`: the master (no `RECURRENCE-ID`) plus its overrides.
- `editTargetOf(root, name)`: the master, otherwise the first component (an orphan override from an invitation to a single occurrence).
- `replaceComponent(root, from, to)`: swaps one component and keeps every sibling and root property.

**Server-side expansion** (`src/data/icalendar/occurrences.ts`, pure). This replaces the browser-side rrule plugin.
- Input: the `VCALENDAR` root, the component name, a window (`Instant`s) and the resolution zone.
- Output: one occurrence per slot. Each has the component that supplies its fields (master or override), `kind` (`single` / `occurrence` / `override`), a `recurrenceId` key, and a typed start/end (`date` / `floating` / `zoned`).
- Uses the existing `getOccurrenceInstantsInRange`, which already honors `EXDATE`, `RDATE` and overridden slots.
- Floating and `DATE` series expand on the wall-clock timeline (UTC, which has no DST) and are converted back to wall time, so no DST artifacts. Zoned series expand in their own zone. Overlap with the window is checked in the resolution zone (RFC 4791 7.3).
- Occurrence end = start + the master's duration. That's the exact duration for timed events and nominal days for `DATE` (RFC 5545 3.8.5.3). `DURATION` is honored.
- The window is clamped to 400 days. A missing bound defaults to a 1-year window. The existing iteration and time caps still apply.
- Recurrence key format, which is also the URL form C will use:
  - `YYYYMMDD` for `DATE`
  - `YYYYMMDDTHHMMSS` for floating
  - `YYYYMMDDTHHMMSSZ` for zoned, normalized to UTC
- Not handled (rare): `RANGE=THISANDFUTURE` overrides and `PERIOD`-valued `RDATE`.

**Feed** (`collect-events.ts`, `toFullCalendarEvent`):
- `CalendarEventView` becomes one entry per occurrence, with typed times and `instanceId`/`recurrenceId`/`kind`. `rruleRaw` stays, for the "Repeats weekly" label.
- FullCalendar gets plain `start`/`end`:
  - `DATE` and floating values have no offset, so the browser shows wall time.
  - Zoned values carry their offset, so the browser converts them to local time.
- `extendedProps` gains `instanceId`, `recurrenceId` and `recurring`. The event `id` is unique per occurrence.
- The rrule plugin, `@fullcalendar/rrule` and `rrule` are removed. The client builds preview and edit URLs from `extendedProps.instanceId`.
- The no-JS month list shows real occurrences, sorted by instant.
- The shared-events path expands through the same code, and `filterViewsByRange` goes away.

**Lossless save** (events and tasks):
- `EventFormData`/`TaskFormData` gain `timeZone`: `""` (floating), `"UTC"`, or the original `TZID` verbatim.
  - `parse-*` fills it in.
  - `build-*` writes `DTSTART`/`DTEND`/`DUE` in that form (keeping the `TZID` param).
  - `UNTIL` follows RFC 5545 3.3.10: a date for `DATE`, floating for floating, UTC `Z` for zoned.
- Update diffs the submitted form against the stored target, parsed with the same parser. Each field group the user didn't change keeps its original properties verbatim; only changed groups are rebuilt. The groups:
  - summary, description, location
  - categories
  - when: all-day, start, end/due, plus `DURATION`
  - recurrence: `FREQ` unchanged keeps the other rule parts and swaps only `COUNT`/`UNTIL`; `FREQ` changed rebuilds the rule; recurrence removed also drops `EXDATE`/`RDATE` and the overrides
  - organizer
  - attendees, compared per address: a kept address keeps its original property
  - tasks also: status, priority, percent-complete
- `UNTIL` from the form = that date at `DTSTART`'s time of day, so the final occurrence is included. Parsing `UNTIL` converts it into `DTSTART`'s zone before taking the date.
- The service swaps the edited component into the stored root with `replaceComponent`. Overrides, `VTIMEZONE`s and root properties survive.
- Read paths (preview, edit, feed, attendee diff, iMIP dispatch hook, tasks list and edit) use `editTargetOf`.

### Alternatives rejected

- **Keep browser-side expansion and send `EXDATE`/`RDATE` lines plus overrides as separate events.** Rejected because:
  - rrule.js handles `TZID` and floating values unreliably.
  - It would keep a second recurrence engine alongside the one `calendar-query` uses.
  - It gives no per-occurrence ids, which C needs.
- **Pin all events to the calendar zone on save.** Rejected: it converts other clients' data, and other servers don't do it.
- **Submit the original form as hidden fields to diff against.** Rejected: diffing against the stored copy is simpler, and it can't be tampered with.

### Known limits after A (picked up by C)

- Moving a series' `DTSTART` leaves existing overrides on their old `RECURRENCE-ID`s. C's "edit all" will shift them.
- `SEQUENCE` is not bumped on edit. C's iTIP work covers it.

### Out of scope, worth a follow-up

- The codec rejects non-IANA `TZID`s (e.g. Outlook's `Eastern Standard Time`), so such objects fail to store at all.
- iMIP inbound (`services/imip/inbound.live.ts`) applies a REQUEST/REPLY through the form. It should store the organizer's object (minus `METHOD`), and a REPLY should only update `PARTSTAT`. After A it at least no longer drops overrides or `TZID`s.

## B. UI rework

Status: done.

### Today

- Calendar: hovering fetches `/ui/calendar/:cid/events/:iid/preview` into a `popover="manual"` card. Clicking an event goes straight to the edit dialog (read-only events show the card instead). The card shows the series master, not the clicked occurrence, and no attendees.
- Edit form: plain text inputs for start/end (`YYYY-MM-DDTHH:mm`), a categories CSV input, an attendees textarea, and an organizer "override" input. New and edit are `<dialog>`s; the no-JS edit is a full page.
- Tasks: a table, with each title opening a full edit page in a new tab. No dialog, no detail view, no client JS. `HX-Trigger: shuriken:tasks-refresh` is sent but nothing listens.
- Contacts (the model): rows link to `/preview` and `contacts.js` opens it in a right-hand `<dialog popover="auto">` overlay (a full sheet on mobile). The same handler returns a hover card (`?variant=hover`), a pane fragment (htmx) or a standalone page (plain GET, the no-JS path). Edit opens in a modal from the pane's Edit button.

### Design

**Routes are addressed by instance.** Today every event URL carries a `:cid` segment that the page, update and delete handlers ignore. The client fills it from the FullCalendar source id, which is `shared-events` (not a UUID) for individually shared events, so those 404. The collection id now appears only where it is genuinely an input (create, import, export, the feed); everything else hangs off the instance, as `/ui/tasks/:iid` already does. `?recurrence=<key>` selects one occurrence; when it is missing, the series is shown.

| Method | Path | Returns |
|-|-|-|
| GET | `/ui/calendar/events/:iid/preview?variant=hover` | hover card fragment |
| GET | `/ui/calendar/events/:iid/preview` (htmx) | detail pane fragment |
| GET | `/ui/calendar/events/:iid/preview` (plain) | standalone detail page (no-JS) |
| GET | `/ui/calendar/events/:iid` | edit form: dialog fragment (htmx) or page |
| POST | `/ui/api/calendar/events/:iid/update`, `/delete` | write |
| GET | `/ui/tasks/:iid/preview` | the same three variants for tasks |
| GET | `/ui/tasks/:iid` | task edit: dialog fragment (htmx) or page |
| POST | `/ui/api/tasks/:iid/update`, `/delete`, `/toggle` | write |

Create stays `/ui/api/calendar/:cid/events/create` and `/ui/api/tasks/:cid/tasks/create`. The old `:cid` page and write URLs are removed; the UI is the only caller.

**Permissions match DAV.**
- Read, preview and edit-form checks are on the instance (already the case for events; added for tasks).
- Update checks `DAV:write-content` on the instance, as DAV `PUT` does. Today the UI checks the collection, so an instance-level write grant works over DAV but not in the UI. Instance checks inherit from the collection, so every grant that works today still works.
- Delete checks `DAV:unbind` on the collection, as DAV `DELETE` does (unchanged).
- The feed sends `readable` and `writable` per event. The shared-events feed computes them per instance instead of defaulting `readable` to true, and redacts free-busy-only instances the same way the calendar feed does. The client decides whether to show Edit from `writable`, and the server still enforces it.

**Occurrence view.** `occurrenceAt(root, name, key, zone)` in `occurrences.ts` returns the occurrence with that `RecurrenceKey`, whether a generated slot or an override. The pane and hover card show its times and, for an override, its fields. The "Repeats …" line comes from the master. A missing or unknown key falls back to the series.

**Linkify** (`src/http/ui/view/components/linkify.tsx`, pure):
- `linkSegments(text)` splits text into `text | url | email` segments. Matches are `https?://…` (trailing `.,;:!?)` trimmed unless a `(` in the URL balances it) and bare `addr@host.tld`. A `mailto:` prefix is absorbed into the email segment.
- `<Linkified text>` renders the segments as text nodes and `<a class="link">` elements. URLs get `target="_blank" rel="noopener noreferrer"`. Preact escapes the text, so there is no HTML injection.
- Used for description and location in the hover card and the pane. Organizer and attendee addresses render as `mailto:` links.
- Has unit tests: punctuation, parentheses, multiple links, `mailto:`, and non-http schemes (`javascript:` stays text).

**Hover card** (`event-hover-card.tsx`):
- Title, a recurring icon with "Repeats weekly", when, location (linkified) and a description clamped to about 6 lines (linkified).
- The links are clickable. The card already stays open while hovered, so the pointer can reach them.
- The Edit button is replaced by an "Open" button that opens the pane.

**Detail pane** (`event-detail.tsx`, `task-detail.tsx`):
- Header: title, the calendar's colour dot and name, then Edit (if writable) and a close button (mobile: Back, as in contacts).
- Sections render only when they have content:
  - When: full date range, the zone id for zoned events, and "Repeats …"
  - Location
  - Description: linkified, `whitespace-pre-wrap`
  - Organizer
  - Attendees: one row per attendee with CN or address, a mailto link, and a PARTSTAT badge (accepted / declined / tentative / needs action) plus a role note for optional attendees
  - Categories as badges
  - Tasks also show status, priority, percent complete and due (red when overdue)
- Without `DAV:read` the pane is redacted the same way the card is today ("Busy", times only).
- A shared component `DetailPane` / `PaneSection` / `DetailRow` is extracted from contacts' `preview-pane.tsx` into `view/components/detail-pane.tsx` and reused by contacts, events and tasks. Contacts' markup and behavior stay the same.
- One generic pane container, `<dialog id="detail-pane" popover="auto" class="detail-pane">`, gets the CSS currently written for `.contacts-pane`. Contacts keeps its ids and switches to the generic classes.

**Client**:
- Calendar:
  - `eventClick` opens the pane for every event, readable or not (preview URL + `recurrence`). The pane's Edit opens the existing edit dialog.
  - Preview and edit URLs are built from `extendedProps.instanceId` alone, so shared-events items work like any other.
  - The pane open/close/stale-token logic moves from `static/contacts.js` into a compiled module, `client/detail-pane.ts`. It ships as its own `detail-pane.js` bundle loaded by the contacts, calendar and tasks pages, and `contacts.js` calls it instead of its own copy.
- Tasks: the title links to `/ui/tasks/:iid/preview` with `data-open-pane`, and the row gets an Edit link with `data-edit-task`. `shuriken:tasks-refresh` closes dialogs and refreshes the table (`hx-get` + `hx-select`, as contacts does). "New task" becomes an inline modal like "New event", keeping `/ui/tasks/new` as the no-JS page.

**Recurring icon:** a new `IconRepeat` in `icons.tsx`. An `eventContent` hook renders the time, the icon (`aria-label="Repeats"`) and the title, but only when `extendedProps.recurring` is true; other events keep FullCalendar's default content. The no-JS list and the tasks table use the same icon in place of the badge / "(repeats)".

**Edit form** (events; tasks share the pieces). Sections, top to bottom:
1. Title.
2. When:
   - `DateRangeField` (`startName="start"`, `endName="end"` or `"due"`, no presets), with the all-day checkbox switching `mode` between `datetime` and `date`. The checkbox handler lives in `forms.client.ts`; without JS the native inputs accept both forms, as today.
   - A zoned event gets `zoneNote="Times in Europe/Berlin"`, from `form.timeZone`.
   - Tasks use two separate `DateField`s, start and due, each optional. A range doesn't fit a task.
3. Repeat: frequency `Select`, with "Ends" as a `Select` (never / after N times / on date) that reveals count or until. Without JS both inputs show, as today. A summary line ("Weekly on Mon, Wed") is shown when the stored rule has parts the form can't edit, with a note that they are kept.
4. Location, description.
5. `<details>` "People" (events only): attendees and organizer. Open by default when attendees exist.
   - Attendees: a `TagCombobox` (`allowCustom`, email validation in the client). Suggestions come from the email addresses of contacts in every address book the user can read. Without JS it is the CSV text input, which replaces today's textarea; the server accepts both separators.
   - Organizer: a plain email input.
6. `<details>` "More": categories as a `TagCombobox` with suggestions from categories already used in the calendar (via `cal_index`, or a scan of the collected events; decided while writing the plan), plus tasks' status, priority and percent complete.
7. Footer: Save / Cancel / Delete, as today. Delete keeps `data-confirm`.

The form still posts the same field names, so `event-write.ts`, `task-write.ts`, `parse*Form` and A's lossless merge are untouched.

**Tasks edit dialog:**
- Add an htmx branch to `handlers/tasks/edit.tsx` and a `TaskEditPopoverForm` fragment.
- Writes go through `hx-post`, triggering `shuriken:tasks-refresh`.
- The toggle button stays a plain form, with `hx-post` added so it refreshes in place.

### Build order

1. Instance-addressed routes, DAV-matching permission checks, per-event `readable`/`writable` in both feeds.
2. `occurrenceAt` in `occurrences.ts`.
3. Linkify component.
4. Shared detail pane: components, CSS, `client/detail-pane.ts`, contacts moved onto it.
5. Events: hover card, detail pane, preview handler variants, standalone page.
6. Calendar client: click opens the pane, `eventContent` recurring icon, `IconRepeat`.
7. Event edit form rework, attendee and category suggestions.
8. Tasks: preview and pane, edit dialog, list wiring, client, `DAV:read` check.
9. `deno task verify`, tests, `deno task ui:assets`.

### Known limits after B

- Category suggestions are not offered yet: the categories field is a free-entry tag box. `cal_index` does not hold CATEGORIES, so suggestions need a query over the stored properties (or an index column).
- Tasks have no hover card; the list's title opens the pane directly.
- The tasks list shows one row per task, not per occurrence, so its pane always shows the series.
- The all-day / timed switch and the repeat "Ends" choice rely on CSS `:has()`.

### Out of B (C)

Per-occurrence actions (edit this/future/all, restore, delete one) attach to the pane's Edit and Delete buttons in C. In B, Edit always edits the series. When the clicked occurrence is an override, the pane says "This occurrence was changed from the series" so the user isn't surprised.

### Answered questions

1. Shared-events items 404: fixed by addressing events by instance (above), with per-instance `readable`/`writable`.
2. Attendee suggestions: every readable address book.
3. Pane logic: one shared compiled module, contacts included.
4. Tasks: two `DateField`s, not a range.
5. Task edit page has no `acl.check`: fixed with `DAV:read` on the instance.

### Alternatives considered

- **Keep click-to-edit and put details only in the hover card.** Rejected: touch devices have no hover, and the decision was a pane.
- **Client-side linkify.** Rejected: the no-JS page needs it too, and server-side keeps it in one place without `innerHTML`.
- **Attendee picker as `SearchPicker`.** Rejected: it holds one value. `TagCombobox` already handles many values, free entry and suggestions.
- **Keep `:cid` in event URLs and send `extendedProps.collectionId`.** Rejected: it fixes the 404 but leaves a URL segment that no handler reads, and two ways to name the same event.
- **A persistent split column for tasks.** Contacts actually uses an overlay despite its comments, so tasks uses the same overlay. Less CSS, and one behavior across the app.

## C. Recurrence editing

- Edit this occurrence / this and future / all.
- Restore an override back to the series.
- The matching delete options. Deleting one occurrence adds an `EXDATE`; this-and-future truncates `UNTIL`.
- Extras: a confirm that names how many occurrences are affected, iTIP to attendees for each case, `SEQUENCE` bumps, and shifting override `RECURRENCE-ID`s when a series moves.
- Spec to be written at the start of C.
