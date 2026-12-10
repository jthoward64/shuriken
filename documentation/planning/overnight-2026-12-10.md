<!--
SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
SPDX-License-Identifier: AGPL-3.0-or-later
-->

# Overnight 2026-12-10: review log

Nothing is committed. Each unit's diff is saved as a patch under
`~/Projects/Scratch/shuriken/overnight-2026-12-10/`, starting from
`00-baseline-step4.patch` (the uncommitted step 4 that was already in the tree).

## Decisions for review

| # | Decision | Why | Easy to reverse? |
|-|-|-|-|
| 1 | Scheduling still runs after the write commits, not inside the write transaction as C0's design says | Scheduling delivers into other users' calendars and patches statuses; holding the PUT transaction across all of that is long and cross-user. Outbox rows are still written by scheduling right after the commit. | Yes |
| 2 | PUT omits `ETag` whenever the server changed what was sent (filled DTSTAMP, SCHEDULE-STATUS written by scheduling); the stored ETag always follows stored content | Resolves C0's open question. RFC 4791 §5.3.4: a server that modifies the stored data MUST NOT return an ETag. SabreDAV does the same; DAVx5 and Thunderbird re-fetch when it is missing. | Yes, `reportableEtag` in the writer |
| 3 | Inbound iMIP REQUEST and CANCEL go through `SchedulingService.deliverIncoming`, like REPLY, instead of the event form | The form path was lossy (overrides, VTIMEZONEs and unknown properties dropped). A CANCEL now marks the copy `STATUS:CANCELLED` instead of deleting it, as on-server delivery does (RFC 6638 §4.1) | Yes |
| 4 | The shared writer is `ObjectWriter` in `src/services/object-writer/` (not `CalObjectWriter`) and covers vCard too | DAV PUT stores vCards through the same steps; leaving them in `put.ts` would keep two write paths | Rename only |
| 5 | Object removal moves the instance to the trash and keeps its content | The DAV delete dropped the component tree, so restoring a DAV-deleted object from the trash brought back an empty resource (reproduced with a test before the change) | Yes |

## Findings not yet fixed

- **Restoring a DAV-deleted collection brings it back empty.** `deleteCollection` soft-deletes each member with `softDeleteInstanceTree` (content dropped), and `CollectionRepository.restore` only clears the collection's own `deleted_at`.
- **COPY/MOVE overwrite** still use `softDeleteInstanceTree` for the overwritten destination, so it lands in the trash without content.

## C0 steps 5 to 7

### Step 5: `ObjectWriter`

- `put.ts` keeps only authentication, path shape, content type, the conditional headers and body decoding. `delete.ts` keeps If-Match.
- Everything else moved into the writer: ACL, Inbox/Outbox and read-only refusal, supported components, UID uniqueness, the RFC 6638 unique-scheduling-object check, DTSTAMP fill, CalDAV validation, VTIMEZONE caching, the transaction, the RRULE index, the birthday regenerate, and scheduling.
- `persistScheduleStatus` (one transaction per attendee, ETag left stale) became `patchScheduleStatuses`: one locked write per PUT through `updateExistingSor`, so the ETag follows the content and the Schedule-Tag stays. The outbox worker's status patch uses it too.
- `ensureDtstamp` returns its input unchanged when nothing was missing, which is how the writer knows it amended the object.
