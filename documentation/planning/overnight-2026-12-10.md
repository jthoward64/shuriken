<!--
SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
SPDX-License-Identifier: AGPL-3.0-or-later
-->

# Overnight 2026-12-10: review log

## Summary

- C0 is done (steps 5 to 7): one write path, `ObjectWriter`, for DAV and the web UI, and the old fire-and-forget iMIP dispatch is gone.
- iMIP and invitations were driven end to end over real SMTP, IMAP and LMTP. That found and fixed a series of bugs listed below, the worst being floating times drifting on every write in a non-UTC process, wake-ups that never fired against Postgres, and organizer updates that wiped attendees' answers.
- OpenCloud's new calendar apps turned out not to use CalDAV at all. shuriken can take Radicale's place for external clients, which is prototyped against real OpenCloud and needs your call on decision 12.
- Verification: `deno task verify` is clean. `deno task test` passes 491 files / 1882 steps. litmus and python-caldav match their baselines. caldav-server-tester output is identical to the pre-session tree. The iMIP harness passes 73/73, the OpenCloud harness 27/27.

Nothing is committed, and the git index is untouched. Each unit's diff is saved as a patch under `~/Projects/Scratch/shuriken/overnight-2026-12-10/`, each relative to the one before:

- `00-baseline-step4.patch`: the uncommitted C0 step 4 that was already in the tree
- `01-c0-steps5-6.patch`: `ObjectWriter`, UI onto it, inbound iMIP through scheduling, dispatch removed
- `02-imip-and-fixes.patch`: everything found with the iMIP harness, the default-calendar and trash fixes, and the harness
- `03-shared-calendars-and-opencloud.patch`: decision 10, `X-Script-Name`, remote-user auth, the OpenCloud harness
- `04-break-testing-fixes.patch`: the provisioning race and the LMTP charset and `451` fixes

`tree-*` files next to them hold the git tree ids, so `git diff $(cat tree-00-baseline) $(cat tree-04-break-testing)` shows the whole night.

## Decisions for review

| #   | Decision                                                                                                                                                          | Why                                                                                                                                                                                                              | Easy to reverse?                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| 1   | Scheduling still runs after the write commits, not inside the write transaction as C0's design says                                                               | Scheduling delivers into other users' calendars and patches statuses; holding the PUT transaction across all of that is long and cross-user. Outbox rows are still written by scheduling right after the commit. | Yes                                 |
| 2   | PUT omits `ETag` whenever the server changed what was sent (filled DTSTAMP, SCHEDULE-STATUS written by scheduling); the stored ETag always follows stored content | Resolves C0's open question. RFC 4791 §5.3.4: a server that modifies the stored data MUST NOT return an ETag. SabreDAV does the same; DAVx5 and Thunderbird re-fetch when it is missing.                         | Yes, `reportableEtag` in the writer |
| 3   | Inbound iMIP REQUEST and CANCEL go through `SchedulingService.deliverIncoming`, like REPLY, instead of the event form                                             | The form path was lossy (overrides, VTIMEZONEs and unknown properties dropped). A CANCEL now marks the copy `STATUS:CANCELLED` instead of deleting it, as on-server delivery does (RFC 6638 §4.1)                | Yes                                 |
| 4   | The shared writer is `ObjectWriter` in `src/services/object-writer/` (not `CalObjectWriter`) and covers vCard too                                                 | DAV PUT stores vCards through the same steps; leaving them in `put.ts` would keep two write paths                                                                                                                | Rename only                         |
| 5   | Object removal moves the instance to the trash and keeps its content                                                                                              | The DAV delete dropped the component tree, so restoring a DAV-deleted object from the trash brought back an empty resource (reproduced with a test before the change)                                            | Yes                                 |

| 6 | Added `"pg": "npm:pg@^8.22.0"` to the import map | Needed for the floating-time fix below. Already in the lockfile as `@effect/sql-pg`'s dependency, so nothing new is downloaded or shipped; flagged because you asked to approve dependencies. The no-dependency alternative (rebuilding the wall time from the local `Date`) loses times in a DST gap | Yes |
| 7 | Inbound REQUEST/CANCEL whose ORGANIZER differs from the recipient's existing copy is refused (LMTP 550) | Lets nobody but the event's organizer rewrite or cancel it; on-server senders always match | Yes, `fromCurrentOrganizer` in `auto-apply.ts` |
| 8 | When the organizer changes DTSTART, DTEND, DURATION, DUE, RRULE, RDATE, EXDATE or STATUS without raising SEQUENCE, the server raises it on that component (a new override starts above the master) | RFC 5546 §2.1.4 MUST; with implicit scheduling the server is the organizer's agent, and neither our UI nor many clients bump it. The stored object changes, so that PUT returns no ETag | Yes, `reviseOrganizerChange` |
| 9 | An organizer's REQUEST merges into the attendee's copy instead of replacing it: the attendee keeps their PARTSTAT unless the component was rescheduled (RFC 6638 §3.2.8 list), plus their TRANSP, PERCENT-COMPLETE, COMPLETED and VALARMs (§3.2.2.1). A REQUEST without the master updates only the occurrences it carries; with the master, overrides it no longer sends are dropped. A CANCEL naming occurrences cancels just those, as cancelled overrides | RFC 6638 §4.1 says "update" the copy; the rest follows the attendee-owned list in §3.2.2.1. A cancelled override (not an EXDATE) keeps a cancelled instance visible, like a whole-event CANCEL does | Yes, `attendee-merge.ts` |

| 10 | Scheduling acts as the **owner of the calendar** holding the object, not whoever wrote it, and someone else needs `CALDAV:schedule-send-invite` (owner organizes) or `-reply` (owner attends) on the owner's Outbox to write, change or delete a scheduling object there | RFC 6638 §3.1, §11.2.2 and §11.2.4 (MUSTs). Before, a sharee with write access who moved the owner's meeting was treated as an attendee of it and got `403 allowed-attendee-scheduling-object-change`. The "edit" sharing tier grants only `DAV:read`+`DAV:write`, so a sharee now gets `need-privileges` until the owner delegates with a DAV `ACL` on their Outbox; the UI share panel has no option for that privilege yet. The alternative (calendar write implies scheduling) is friendlier but breaks a MUST | Yes, `authorize.ts` |

Also: the Schedule-Tag rule-2 test used to have the organizer set bob's PARTSTAT to ACCEPTED; under decision 9 an attendee's PARTSTAT is theirs (RFC 6638 §3.2.1 says the server SHOULD reject an organizer setting it), so the test now has the organizer change its own PARTSTAT. Rejecting such a PUT outright (the SHOULD) is not implemented.

| 11 | Honour `X-Script-Name` from trusted proxies: hrefs, the well-known redirect and Destination/href parsing use the proxy's mount (e.g. `/caldav`) instead of `/dav`. Every href is now built from a per-request `ctx.davRoot` | OpenCloud forwards `/caldav/...` unchanged and names the mount in `X-Script-Name` (the WSGI convention Radicale follows); it serves its own file WebDAV under `/dav/`, so shuriken cannot use that prefix behind it. Rewriting response bodies instead was rejected: it would also alter user data that mentions the URL. Output without the header is byte-identical | Yes, `src/http/script-name.ts` |
| 12 | **Re-added trusted-header auth** (`REMOTE_USER_HEADER`, `REMOTE_USER_AUTO_PROVISION`, `REMOTE_USER_EMAIL_DOMAIN`), off by default | The project CLAUDE.md records that `X-Remote-User` proxy auth was removed in favour of OIDC, so this reverses a past decision and needs your call. It is the only way to sit where Radicale sits: OpenCloud's proxy authenticates the user and passes only `X-Remote-User` (the user's UUID). Guard rails: honoured only from `TRUSTED_PROXIES`, and refused outright (with a startup warning) while that is the default `*`, since anyone could then name any user | Yes, delete `remote-user.ts` and the composite step |

## OpenCloud

**What the research found** (source-checked; repos cloned under `~/Projects/Repos/opencloud-eu/`):

- OpenCloud's new calendar and contacts web apps (`web/packages/web-app-appointments`, `web-app-contacts`, first commit 2026-12-03) do **not** use CalDAV/CardDAV or Radicale. They call OpenCloud's own REST `/groupware/` service, which speaks JMAP to Stalwart (`opencloud` branch `groupware`, `services/groupware`). Backing those apps would mean a JMAP Calendars/Contacts server, or a new non-JMAP supplier in their groupware service; that is a different project from shuriken.
- Radicale serves only external DAV clients (Thunderbird, DAVx5, Apple). OpenCloud's proxy routes `/caldav/`, `/carddav/` and both `.well-known` paths to it with `X-Remote-User` = the OpenCloud user's UUID and `X-Script-Name` = the prefix (`opencloud-compose/config/opencloud/proxy.yaml`). Radicale auto-creates `def-calendar` and `def-addressbook` per user. The web UI only probes `/.well-known/caldav` and shows the URL on the account page.

**Prototype: shuriken in Radicale's place.** Needed decisions 11 and 12, plus the IPv4-mapped fix below. `external-test-suite/opencloud/` (`run.sh up|test|down|all`) runs real OpenCloud 9.3.0 (the version opencloud-compose pins) in podman with the opencloud-compose proxy routes pointed at shuriken. `driver.py`, as an external client through OpenCloud, checks 27 things, all passing: discovery redirects into `/caldav` and `/carddav`, principal and home sets under the mount, a first-time user provisioned with a calendar and address book, PUT/GET/conditional PUT/DELETE, calendar-query and sync-collection hrefs, MKCALENDAR, MOVE with a `/caldav` Destination, vCards through `/carddav`, a second OpenCloud user unable to read the first's calendar, a spoofed `X-Remote-User` sent straight to shuriken refused, and eight simultaneous first requests from a new user all succeeding.

To deploy it: in OpenCloud's `proxy.yaml`, point the four Radicale routes' `backend` at shuriken; on shuriken set `TRUSTED_PROXIES` to OpenCloud's address, `REMOTE_USER_HEADER=X-Remote-User`, `REMOTE_USER_AUTO_PROVISION=true`.

**Limits of the prototype**

- The proxy sends only the user's UUID, so a provisioned user's email is `<uuid>@remote-user.invalid`: their scheduling address and iMIP identity are not a real mailbox. Linking to OpenCloud's directory (Graph API or LDAP) by UUID would fix it.
- Provisioning is serialized within one process; two replicas could still race on a user's first contact.
- The OpenCloud account page tells users to log in with their username while shuriken sees the UUID; harmless, since the proxy authenticates, but the shuriken principal's slug is derived from the UUID.
- Collections are named `primary`, not Radicale's `def-calendar`/`def-addressbook`. Clients discover them through the home sets; a migration of existing Radicale data would have to map the names.

## Bugs found and fixed (with how they were proven)

- **Floating times and DATEs drift on every write in a non-UTC process.** node-postgres turns `timestamp` and `date` into local-zone `Date`s; `timestampStr` read them as UTC. On this machine (EDT) a floating 09:00 became 13:00, then 17:00 on the next PUT. Production containers run in UTC, which hid it, as do the Docker-based external suites. `PgClientLive` now has node-postgres hand both types over as text (`pgTypeParsers` in `src/db/client.ts`). Reproduced against the harness Postgres, fixed, re-run including a DST-gap wall time.
- **Real-time wake-ups never fired against Postgres.** `@effect/sql-pg`'s `listen` drops a notification whose payload is empty, and both the WebDAV-Push and iMIP outbox triggers sent `''`. Push and iMIP only ever went out on their one-minute sweeps. Migration `20261210060000_notify_payload` sends `'wake'`. PGlite delivers empty payloads, so the tests never saw it; `src/db/notify-payload.integration.test.ts` asserts on the payload and fails without the migration.
- **SMTP without a username could not send.** The mailer always passed `auth`, and nodemailer fails an AUTH with empty credentials (`EAUTH`), which the outbox classified as transient and retried for hours. `auth` is now omitted when no username is set. The attempt log now carries the failure reason.
- **`TRUSTED_PROXIES` never matched an IPv4 proxy on the default listener.** Deno's dual-stack `::` listener reports IPv4 clients as `::ffff:a.b.c.d`, which no IPv4 entry (exact or CIDR) matched, so `X-Forwarded-*` from a listed IPv4 proxy was silently ignored. Found when OpenCloud's requests arrived from `::ffff:192.0.0.5`; the matcher now unmaps them.
- **A new remote user's simultaneous first requests failed** (7 of 8 got 401 as they raced to provision). Found with the OpenCloud harness; provisioning is now serialized.
- **Inbound mail in any charset but UTF-8 was mangled.** The LMTP listener decoded the socket as UTF-8 before MIME parsing, and the calendar attachment was then read as UTF-8 regardless of its `charset`, so a Latin-1 `Café` arrived as `Caf�`. Bodies now travel as bytes and the calendar part is decoded in its declared charset. Found by sending 8-bit Latin-1 mail into LMTP.
- **Unparseable calendar data got LMTP `451`** (temporary), so the sending MTA would retry it for days. It is now `550`.
- **The PGlite test dump went stale silently.** `src/testing/test-db-cache.tar.gz` was only rebuilt when missing, so a new migration was not applied in tests until someone deleted it. The helper now compares the dump's applied migrations with the folder and rebuilds when they differ.

- **iTIP messages reused the stored DTSTAMP, and a reschedule kept SEQUENCE.** An update was indistinguishable from the original by the RFC 5546 §2.1.5 ordering, so recipients could drop it as a duplicate. Every outgoing REQUEST/CANCEL/REPLY now carries its creation time as DTSTAMP (RFC 5545 §3.8.7.2), and see decision 8.
- **Organizer updates overwrote the attendee's copy wholesale** (on-server and iMIP alike): the attendee's ACCEPTED went back to NEEDS-ACTION, their VALARMs vanished, a REQUEST for one occurrence replaced the whole series with that occurrence, and a CANCEL for one occurrence cancelled the series. See decision 9.
- **A new invitation reset every attendee's PARTSTAT** on the recipient's copy, not only the recipient's own.

## iMIP harness

`external-test-suite/imip/` (`run.sh up|test|down|restart|all`): a throwaway Postgres, GreenMail for SMTP and IMAP, and the server from the working tree with mail and LMTP on, on ports that do not clash with a dev server. `driver.py` (stdlib only) runs 62 checks over the organizer flow (on-server bob, off-server carol over SMTP and IMAP), the attendee flow (dave's Google-style and Outlook-style mail into LMTP), the web UI, recurring series with per-occurrence REQUEST and CANCEL, a forged organizer, and non-ASCII text. All pass. It is not wired into `external-test-suite/run.sh`, which is Docker-only, and has no baseline file; it asserts directly.

- **Restoring a DAV-deleted collection brought it back empty.** DAV DELETE soft-deleted each member with its content dropped, and restore revives only the collection row. DAV and UI collection deletes now share `removeCollection` (`src/services/collection/remove.ts`), which soft-deletes the collection alone so restore brings its members back, as the UI path already did. That also gave DAV the UI's retention-0 hard delete (it used to soft-delete forever with no purge in that mode) and gave the UI the DAV path's subscription-claim release (a subscription deleted from the UI kept being polled).
- **The default calendar could be deleted** (RFC 6638 §4.3 MUST NOT); the invitations that followed went only to the Inbox. Both delete paths now refuse it with `CALDAV:default-calendar-needed`.
- **`schedule-default-calendar-URL` PROPPATCH**: a slug href (what PROPFIND hands clients) was silently ignored, an invalid one reported success, and removing the property was allowed. The href is now resolved like any request path; an invalid target fails with `CALDAV:valid-schedule-default-calendar-URL` and removal with `CALDAV:default-calendar-needed`.

## Findings not yet fixed

- **COPY/MOVE overwrite** still use `softDeleteInstanceTree` for the overwritten destination, so it lands in the trash without content. Restoring it would also collide with the resource that replaced it at the same slug, so I left it rather than guess what you want there.
- `isLocalAddress` in `imip/build-message.ts` is used only by its own unit test (it was already unused before tonight).
- The committed `caldav-server-tester/baseline.txt` is empty, so that suite always reports a regression. Its output is identical between the baseline tree and tonight's tree (43 lines); `./run.sh caldav-server-tester --update-baseline` would accept it.
- The project CLAUDE.md says the push listener only ever ran against PGlite; it has now run against real Postgres (see the NOTIFY fix). I did not edit CLAUDE.md.

## C0 steps 5 to 7

### Step 5: `ObjectWriter`

- `put.ts` keeps only authentication, path shape, content type, the conditional headers and body decoding. `delete.ts` keeps If-Match.
- Everything else moved into the writer: ACL, Inbox/Outbox and read-only refusal, supported components, UID uniqueness, the RFC 6638 unique-scheduling-object check, DTSTAMP fill, CalDAV validation, VTIMEZONE caching, the transaction, the RRULE index, the birthday regenerate, and scheduling.
- `persistScheduleStatus` (one transaction per attendee, ETag left stale) became `patchScheduleStatuses`: one locked write per PUT through `updateExistingSor`, so the ETag follows the content and the Schedule-Tag stays. The outbox worker's status patch uses it too.
- `ensureDtstamp` returns its input unchanged when nothing was missing, which is how the writer knows it amended the object.
