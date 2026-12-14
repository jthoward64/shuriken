<!--
SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
SPDX-License-Identifier: AGPL-3.0-or-later
-->

# Performance plan

Goal: beat every server but rustical on reads, ideally on writes too, within the
benchmark's budget (app 1.5 CPU / 768 MiB, db 0.5 CPU / 256 MiB).
No full benchmark runs; targeted cells only (`SERVERS`, `SCENARIOS`, `SIZES`, `VUS`).

## Where things stand (Deno, end of Phase 1)

Latest targeted cells, 8 VUs (pg_stat_statements on, which costs a little):

| cell | v0.9.1 | now | baikal (v0.9.1 full run) | limited by |
| --- | --- | --- | --- | --- |
| get 10000 | 233 | 630-640 | 475 | Postgres |
| multiget 10000 | 43 | 134 | 374 | app CPU |
| propfind_d1 100 | 125 | 264 | 305 | app CPU |
| query_range 100 | 92 | 196 | 314 | app CPU |
| create 100 | 74 | 160 | 394 | Postgres |
| edit 100 | 50 | 94 | 217 | Postgres |
| card_edit 100 | 38 | 62-67 | 36 | Postgres |
| recur_override 100 | 44 | 80 | 445 | Postgres |

v0.9.1 and baikal come from the full run, "now" from the profiling setup, so
compare them loosely. GET costs ~0.9 ms of app CPU per request (was ~4 ms).

- Postgres per GET (~650 us): the recursive ACL query (`getAccess`) ~45%,
  properties ~20%, path ~15%, auth ~9%. Fewer statements did not cut DB time;
  the ACL query is the lever.
- Writes are Postgres-bound with the app half idle; see "After the Bun port".
- App CPU on GET: Effect ~36% (context copies, interpreter), GC ~13%, Drizzle
  ~5%, our code ~9%.

## Done in Phase 1

- Runtime: native Temporal and rrule-temporal 2 (`afb19402`).
- SQL: compiled once per query (`93522143`), named statements (`0ce5a5f3`),
  GET-path queries prepared once via `preparedQuery` (`9b71685f`).
- Round trips: ACL chain in one recursive query (`619c321c`); component tree in
  2 concurrent queries (`d6df05b2`); multiget hrefs in one query (`5e2b3b53`);
  principal/collection/instance in one query (`145172d9`); role and privileges
  in one ACL query, evaluated once per GET (`f51bca38`, `996fe14f`).
- Per item: shared privilege elements and cheaper dates (`ef979b7a`); direct
  XML writer (`257a675f`); iCal/vCard encode without Schema re-validation
  (`bef82ca2`); uncounted RRULEs expanded from the window (`c6b3f87f`).
- Effect: spans opt-in behind `TRACE_SPANS` via `traced()` (`cf5605f7`).
- Writes: tree inserted with one multi-row INSERT per table, app-side UUIDv7
  (`cb9ba42e`).
- Fixes found on the way: super_admin as a DAV:all grant instead of a bypass,
  so admins get full read (`75bb046d`); malformed percent-escapes are 400
  (`e9281700`); replaced trees and purged entities deleted instead of leaked,
  plus `deleted_at` dropped from tree rows (`0fa93eac`, `1de1cac3`).
- Memory: `DENO_V8_FLAGS=--max-old-space-size=384` in the bench compose
  (`b84ad74f`); V8 sized its heap from host memory inside the 768M container.

## Open

- rrule-temporal iteration cap (agreed fix, deferred): it throws
  `Maximum iterations (10000)` for rules that can never match or are too dense,
  and `filter-cal.ts` does not catch it, so the calendar-query fails.
  `c6b3f87f` removed most cases, not all. Plan:
  1. catch the iteration error once in `visitOccurrences` and end the series;
  2. pass `maxIterations` = `maxOccurrencesChecked` so our caps decide
     (`FREQ=HOURLY;COUNT=20000` then expands; an impossible rule costs ~200 ms);
  3. later: flag impossible rules at write time (cal_index) so queries skip them.
  Tests: an impossible rule, a dense COUNT rule queried late. Open question:
  `includeDtstart` is off, so a DTSTART that does not match the rule is not an
  occurrence (RFC 5545 counts it for COUNT, but calls an unsynchronised DTSTART
  undefined).
- Duplicate instance read on GET (decided): `parseDavPath` returns
  `{ path: ResolvedDavPath, instance: Option<InstanceRow> }`, defined in
  `src/http/dav/`, so the domain type gains no services dependency; the 22
  handlers that re-read the instance move over one by one, GET first.
- Unprepared queries: 193 of 202 `runDbQuery` sites still rebuild SQL per
  call. Prepare the hot ones per cell (multiget, propfind, reports, writes).
- Memory: propfind_d1 10000 x8 needs the 384M heap cap to survive. Streaming the
  multistatus per response instead of building it whole is still open.

## Phase 2: Bun migration (Node secondary)

Surface: `Deno.serve` (6), LMTP `Deno.listen`/`Deno.Conn`, `Deno.resolveDns`
(network guard), `Deno.bundle` (13, client JS build), script file I/O and
`Deno.exit`, `@std/testing/bdd` + `@std/expect` in 195 test files, `deno.json`
tasks, Dockerfile. Re-baseline the Phase 1 cells on Bun afterwards.

Adapter bench (synthetic DAV-shaped handler, one pinned core, oha c=32; CPU
per request vs `Deno.serve`; harness and results in
`~/Projects/Scratch/shuriken/adapter-bench`):

| server | CPU/req vs Deno | peak RSS |
| --- | --- | --- |
| `bun compile` (AOT, 1.5 canary), `Bun.serve` | ~25% less | 53 MB |
| Bun 1.4.5 `Bun.serve` | ~20% less | 66 MB |
| Node 26 `node:http`, no Web objects | same | 193 MB |
| Node 26 `@hono/node-server` | ~30% more | 282 MB |
| Node 26 `@effect/platform-node` | 3-9x | 564 MB |
| scriptc `node:http` | ~20% less | 5 MB |
| scriptc + Hono | ~30% more | 24 MB |

- Bun's `node:http` emulation (1.4.5) is slower than Node's; on Bun serve via `Bun.serve` only.
- scriptc cannot compile Effect natively: Effect's core returns the result of a void-typed `resume(...)` call (SC1090, 23 sites), plus missing Node globals. `bun compile` AOT compiles Effect 4.2.1 and runs it.

Decisions:

- Bun primary, Node secondary. `HttpListener` behind `src/platform/` with a
  `Bun.serve` impl and a `@hono/node-server` impl; one entry file per runtime,
  no runtime checks in shared code. LMTP, DNS and file I/O use `node:*` on both
  unless Bun's emulation measures slow.
- Web `Request`/`Response` stay the handler boundary (128 files take a
  `Request`, 190 `new Response`, 33 `formData()`). A transport-neutral request
  type would bring Node to Deno's cost; rejected for now since it only helps
  the secondary runtime.
- `bun compile` AOT is an optional build target of the Bun entry.
- Effect 4.2.1 stable; HTTP imports move from `effect/unstable/http` to `effect/http`.
- Full rewrite in Rust or C# rejected; hot spots move to Rust via napi-rs
  (loads in Bun, Node and AOT builds), one crossing per operation, not per item.

Open:

- Test runner: `node:test` or vitest; must run on Bun and Node.

Risks to check before porting:

1. `@effect/sql-pg` on Bun, including `PgClient.listen` (WebDAV-Push).
2. PGlite on Bun (test DB).
3. Test runner on both runtimes.
4. One esbuild bundle running on both (Node has no TSX type stripping).

Port notes:

- Pin Effect packages to exact versions. Caret ranges let npm resolve
  `@effect/platform-node-shared` (then `effect`) to a different release than
  the rest, which fails at startup; Deno's lockfile hid this.
- `NodeRuntime.runMain` under Bun is unverified; check whether the Bun entry
  should use `@effect/platform-bun` instead. `@effect/platform-node` 4.2.1
  also depends on `redis`.
- Compression moves to the reverse proxy (Envoy `envoy.filters.http.compressor`);
  `Deno.serve`'s `automaticCompression` has no equivalent in `Bun.serve` or Hono.
  Envoy's default `content_type` list omits `application/xml`, so multistatus
  needs it listed. By default Envoy strips strong ETags from compressed
  responses, which breaks `If-Match` on writes; set
  `disable_on_etag_header: true` so ETag-bearing GETs stay uncompressed while
  multistatus bodies (ETags inside the XML) still compress. Whether it
  compresses PROPFIND/REPORT responses is undocumented: test it. Document the
  proxy's role in the Helm chart and deployment docs. In-app compression is
  an acceptable fallback if the proxy route falls short (web
  `CompressionStream` runs on both runtimes); the same ETag rule applies.
- The bench compose sets `DENO_V8_FLAGS=--max-old-space-size=384` for the 768M
  cap. Bun runs on JavaScriptCore, which has no such flag; re-check the OOM
  cells (Phase 1 item 1) on Bun.
- Bun loads `.env` automatically. Unit tests currently run without it (only
  integration tasks pass `--env-file`); disable autoload for unit tests.
- `bun compile` (AOT) exists only in `1.5.0-canary`, not 1.4.5 stable:
  `mise use 'github:oven-sh/bun[asset_pattern=bun-linux-x64.zip]@canary'`.
- Deno tooling to replace: `#src/*` (deno.json import map) to `package.json`
  `"imports"` plus `tsconfig` paths; `deno check` to `tsc`; JSR `@std/path`
  and `@std/fs` to `node:path`/`node:fs`; `Deno.bundle` in the client build
  to esbuild or `Bun.build`; Biome run through `bunx`/`npx` instead of
  `deno run`; `deno.json` tasks to `package.json` scripts; Dockerfile, the
  bench compose service, and `bun` in `mise.toml`.
- Update `CLAUDE.md` as part of the port: Runtime & Tooling, Testing and HTTP
  Server sections are Deno-specific, and it forbids npm and any runner but
  Deno's. Record the Bun/Node split and the `HttpListener` boundary there.
- Package manager: npm or pnpm, implementer's choice.

Rust hot-spot order, re-profiled on Bun first: recurrence check (41-51% of
query_range/query_expand on Deno), calendar-data encoding (~10%), per-member
PROPFIND props and multistatus building. The Effect interpreter (~36% of GET)
is orchestration and stays in TS.

## After the Bun port

Re-profile on Bun before starting any of these; the numbers below are from Deno.

1. Writes (wall times inflated by throttling, so direction only):
   - `deleteByEntity` ~5 ms wall: per-row cascades (incl. cal_index); set-based
     child deletes would cut them. ~30-45 min.
   - card_edit's `select distinct on (card_index.entity_id)` ~4 ms: check its
     plan. ~20-60 min.
   - `UPDATE dav_collection SET synctoken` ~22 ms wall per write: lock wait, all
     writers to one collection serialise on its row until commit. The token is
     assigned in a BEFORE trigger because the instance row stores it, so
     shortening the hold means restructuring revision assignment (RFC 6578
     semantics; check in before changing behaviour). ~1-3 h.
2. Auth cache, option A (agreed): cache username+password -> auth_user id,
   stored credential hash and principal; on a hit, the path-resolution query
   confirms the auth_user row still exists with the same hash and a live
   principal, and returns the role. A miss or mismatch falls back to full auth,
   so nothing is ever stale and auth costs no query of its own. Needs a design
   check-in on where the cache lives and how the HTTP router hands the
   tentative result to the DAV router. ~2-3 h.
3. Effect overhead, ~36% of app CPU on GET:
   - ~12% context copies: 33 per GET. Reducible ~19: remaining 9 `withSpan`
     sites (6), metrics with attributes (7; pre-build one metric per label
     set), drizzle `EffectCache` provided per query (6; provide the same
     instance once so `provideService` short-circuits, unverified). Not ours:
     @effect/sql scopes (6), scheduler, log annotations, RequestId.
   - ~15% fiber interpreter (primitives per `yield*`/flatMap/map, exits,
     resumes): the floor for Effect; only fewer steps per request reduces it.
   - ~4% remaining spans (stack capture, span ids): move `withSpan` behind
     `TRACE_SPANS`.
   - ~1.3% metric attribute merging.
   Estimated win for the reducible part: ~10-12% of app CPU per GET.

## Bun re-profile (2026-12-13)

Source run on the Bun canary under a systemd scope (1.5 CPU, 768M; 3G when
CPU-profiling, since `--cpu-prof` adds ~1.6 GB on multiget), Postgres in
`shuriken-prof-db` (0.5 CPU), size 100, 8 VUs. Harness:
`~/Projects/Scratch/shuriken/bun-prof/prof-cell.sh` (CPU per request from
cgroup counters, `pg_stat_statements`, wait-event and lock-holder sampling).

Postgres CPU is now the limit, not the app:

| cell | app CPU/req | db CPU/req |
| --- | --- | --- |
| multiget | 5.2 ms (profiled) | 3.7 ms |
| recur_override | 3.5-3.9 ms | 6.5-7.1 ms |
| create | 2.4-2.9 ms | 4.0-4.3 ms |
| edit | 4.1 ms | 6.0-6.2 ms |

- multiget: the `dav_property` + `dav_parameter` load is ~66% of DB time
  (~490 rows x 22 columns per 50 events); the recursive ACL query runs 3x per
  request, ~21%. Seq scans are the right plan at this size; indexes are not the
  lever (recheck at 10000). App side: `encodeICalProperty` 13%, row decoding
  9%, Effect `Match` built per call ~6%.
- recur_override DB CPU per write (~7 ms): `cal_index` insert in the trigger
  ~2.8 ms, `dav_property` inserts 1.7, per-row cascade deletes of the old tree
  ~1.1 (`dav_parameter` 18x per write), ~27 FK `FOR KEY SHARE` checks on
  `principal` 0.8, `rrule_occurrence` update 0.6, push 0.65, ACL 0.55.
- Collection synctoken lock: the holder spends ~86% of its hold in the commit
  WAL flush, ~11% in the instance UPDATE and its triggers, ~3% waiting on the
  app. A commit-time token (deferred constraint trigger) cut lock waits from
  517 to 135 samples but left throughput unchanged and cost +0.8-1.3 ms DB CPU
  per create/edit (second `dav_instance` write); reverted. Pipelining COMMIT
  would save ~3% of the hold; not worth it.
- Write rps is noisy between identical runs (recur_override 48-91), likely
  host fsync latency; compare DB CPU per request for writes.
- Memory without the profiler: multiget ~300 MiB steady, recur_override
  ~160-190 MiB.
- `force_generic_plan` on the index triggers: the `cal_index` insert saved
  ~0.16 ms planning per call (0.75 ms exec unchanged), so it was kept
  (`20261213160000_cal_index_trigger_generic_plan`). On `card_index` the generic
  plan ran ~3x slower (0.93 -> 2.72 ms exec, no planning to save), so it was left
  off there. Planning is ~1% of all DB time, so app queries are not worth it.
- The "~27 `principal` FK checks" were every FK check of the write:
  pg_stat_statements on PG 18 merges all `SELECT ... FROM ONLY <t> x ... FOR KEY
  SHARE OF x` RI queries into one entry, shown under whichever table came first.
  They are per inserted tree row, the price of the FKs.
- The tree-delete cascade's `cal_index` step scanned all of `cal_index_pkey`
  per component (only a partial index on `component_id`), growing with the
  table; fixed with a full index (`20261213180653_cal_index_component_full_index`).
  With it, warm, the single cascading delete is 0.33-0.36 ms for a 3-component
  event and leaf-first set-based deletes 0.43-0.46 ms, so the cascade stays.

Baikal 0.13.1 (sabre/dav 4.7.1), read for comparison: one row per object with
the client's bytes as a blob and a few extracted columns; multiget is one
SELECT returning the bytes; writes autocommit each statement, so its synctoken
row is locked for one statement. Apache runs several PHP workers and used
>120% CPU in 344/1138 samples, so CPU-bound cells start ~1.5x behind
(query_range 212 vs 314 is that ratio).

Decided: no denormalization (no stored body, no materialized rendering); the
component tree stays the source of truth.

Later, if same-collection write contention shows up in practice: revisions in
a narrow change-log table written at commit; or xid-based sync tokens
(lock-free, but redesigns tokens, tombstones, CTags and push tokens).
`synchronous_commit = off` on DAV writes removes the WAL wait from the hold at
a durability cost (needs a decision).

Next, by DB CPU per write: skip the `cal_index` rebuild when nothing indexed
changed; select only the columns rendering needs in tree loads; one ACL check
per request. Unindexed FKs off the write path (hard deletes only):
`dav_schedule_message.entity_id`/`sender_user_id`,
`dav_collection.parent_collection_id`, `dav_acl.principal_id`,
`share_link.user_id`, `share_link_calendars.calendar_id`,
`bulk_job.collection_id`.

## Phase 3: multi-core

Bun is primary, so the mechanism is open: `node:cluster` on Node, Bun's options
unverified. Per-process state to resolve: argon2 verify cache, rate-limit
state, DB pool sizing against the db's connection limit, and one-off work that
must run once (startup tasks, push listener, LMTP, metrics server). Memory per
process against the 768 MiB cap. Effect `unstable/workers` stays an option for
offloading a single hotspot.

## Harness

- SabreDAV has a flat ~130 ms floor on every operation; likely a config problem.
- Rustical fails 74-92% of query_range (wrong answers).
- Radicale and baikal fail many 10000-item cells.

## Measuring

Native bundle (`deno bundle --unstable-bundle --platform=deno --packages bundle`)
under a systemd scope (1.5 CPU / 768M, no swap), Postgres in podman
`shuriken-prof-db` (0.5 CPU / 256M, pg_stat_statements on), 20 s per cell, A/B
back to back. With Postgres pinned, compare CPU per request (app CPU / rps), not
rps. Profiles and bundles live in `~/Projects/Scratch/shuriken`.
