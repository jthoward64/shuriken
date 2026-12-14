<!--
SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
SPDX-License-Identifier: AGPL-3.0-or-later
-->

# shuriken-ts

A CalDAV/CardDAV server implementation in TypeScript.

## Agent operations

- If you find what might be a bug, always prompt the user for more information rather than assuming that it is or is not intentional.
- Ask the user for guidance rather than making assumptions.
- Always ask for clarification and additional information as needed before starting to write code.
- When writing code, always follow the coding principles and guidelines outlined in this document, and ask for feedback and review from the user to ensure that the code meets their expectations and requirements.
- If you encounter a situation where the requirements are unclear or conflicting, ask the user to help prioritize and clarify the requirements before proceeding.
- While planning, make notes of alternatives considered and why they were rejected, prompt the user if a decision needs to be made

## Runtime & Tooling

- **Runtime**: **Bun** is primary (the canary pinned in `mise.toml`); production runs an AOT executable from `bun build --compile --bytecode` (`bun run build`). **Node 26** is secondary: it runs an esbuild bundle (`npm run bundle:node`, then `start:node`), since Node cannot strip types from TSX. Use `bun` to run scripts and tests. There is no Deno support.
- **Dependencies**: declared in `package.json`, installed with **npm** (`package-lock.json`); `bun run` runs the scripts. Don't use yarn, pnpm or `bun install`. Effect packages are pinned to exact versions: a caret range lets npm resolve `@effect/platform-node-shared` (and with it `effect`) to a different release than the rest, which fails at startup.
- **Module specifiers**: relative and `#src/*` imports must carry explicit `.ts` extensions. `#src/*` maps to `./src/*` through `package.json` `"imports"`.
- **Scripts**: in `package.json`, run via `bun run <name>`: `start` (Bun, from source; loads `.env`), `dev` (builds the UI assets, then `scripts/dev.ts` rebuilds them and restarts the server on change), `build` (the AOT executable `dist/shuriken`), `bundle:node`/`start:node`, `test:unit` (`*.unit.test.ts`, no `.env`, no DB), `test:integration` (`*.integration.test.ts`, loads `.env`), `test:node:unit`/`test:node:integration` (the same on Node), `check` (`tsc`), `lint`/`format`/`fix` (Biome), `verify` (`check` + Biome `check` - run this before considering work done), `migrations:gen`/`migrations:run` (drizzle-kit), `db:reset`/`db:seed`, `studio` (drizzle-kit studio), `ui:css`/`ui:js`/`ui:compress`/`ui:assets` (UI asset build), `hooks` (installs the `.husky` git hooks path).
- **Commands**: the server (`src/cli.ts`) applies pending migrations and then serves; `migrate` only applies them. Nobody migrates by hand: the container's default command does it.
- **TypeScript**: TypeScript 7 (`tsc`, the native compiler), configured by `tsconfig.json`. Strict mode (plus `noUncheckedIndexedAccess`, `noImplicitOverride`, `verbatimModuleSyntax`). No `any` ever. Use `unknown` and then narrow with runtime checks as needed. The only time `any` is allowed is internal to very small functions in order to satisfy _extremely_ complex generics.
- **Biome**: Use Biome (`biome.jsonc`) for linting and formatting, pinned to 2.6.10 in `package.json`. Warnings, errors, and infos should all be fixed. Prefer using Biome's autofix features (`bun run fix`) where possible, but feel free to make manual adjustments as needed. Disabling or ignoring lint rules requires express approval from the user.

## Effect

All application logic must use [Effect](https://effect.website) (`effect` 4.2.1, with `@effect/platform-bun`, `@effect/platform-node`, `@effect/sql-pg` and `@effect/sql-pglite` at the same exact version; former `effect/unstable/*` modules live at `effect/*`, e.g. `effect/sql`, `effect/devtools`). This means:

- Represent all operations as `Effect<A, E, R>` — never throw, never return bare `Promise`.
- Write logic in small composable functions and effects.
- Write wrappers for external APIs (HTTP, DB, file system) that return `Effect`.
- Model errors as `Data.TaggedError` classes (e.g. `class NotFound extends Data.TaggedError("NotFound")<{ ... }> {}`); never use plain `{ _tag }` object literals or raw `Error` subclasses.
- Use `Context.Service` (the v4 DI API) for dependency injection; never import service implementations directly in business logic. (`Effect.Service` and `Context.Tag` are not used in this codebase - some XML helper files even have a comment noting they're deliberately _not_ an `Effect.Service`.)
- Use `Layer` to compose and provide dependencies at the application boundary (see `src/layers.ts` for the top-level `AppLayer`).
- Prefer `Schema` from `effect` for runtime validation and parsing at system boundaries (incoming requests, DB results). In practice most service/repository interfaces are still plain `Context.Service` shapes rather than `Schema`-derived — reach for `Schema` at true external boundaries (HTTP bodies, DB rows) rather than internal service contracts.
- Use `Logger` from `effect` for structured logging; never `console.log` in application code.
- Use `FiberRef` or `Span` to propagate request-scoped context (e.g. `requestId`) through the effect system for traceability. Current usage is narrow (`FiberRef` in `src/services/component/repository.live.ts` and `src/http/smtp-headers-ref.ts`; `withSpan` in a handful of files) — there is no single `requestId` `FiberRef` threaded through every request yet. Follow the rule for new code; don't treat existing narrow usage as the ceiling.
- Use `Effect.gen` for complex effectful logic that would be unwieldy with manual chaining.
- Use `@effect/platform` for filesystem, kv storage, paths, workers, etc.
- Functions should _accept_ and return Options or Results where appropriate, rather than nullable/undefined values or throwing errors. This keeps consistency in types (we don't have to convert to/from undefined/null/throw at every boundary) and forces handling of edge cases.
- Do not directly access internal properties of Effect objects (e.g. `_tag`, `_A`, `_E`, `_R`); use effect's combinators and utilities to work with them instead. The internal structure of Effect is an implementation detail that may change, and relying on it can lead to brittle code.
- When working with `Option`, always prefer combinators over manual `isSome`/`isNone` + `.value` access:
  - Transform the inner value: `Option.map(opt, f)` instead of `isSome(opt) ? f(opt.value) : Option.none()`
  - Extract with a fallback: `Option.getOrElse(opt, () => default)` instead of `isSome(opt) ? opt.value : default`
  - Extract as nullable: `Option.getOrUndefined(opt)` / `Option.getOrNull(opt)` instead of `isSome(opt) ? opt.value : undefined`
  - Branch on Some/None: `Option.match(opt, { onSome: f, onNone: g })` instead of ternary with `.value`
  - The only acceptable use of `isSome`/`isNone` is when no other options apply (for example mapping the option to a failure case)
  - Note: a lot of existing code (e.g. `src/startup.ts`, `src/services/scheduling/service.live.ts`, `src/http/dav/router.ts`) still uses manual `isSome`/`isNone` guard clauses. That's legacy debt, not the target style — prefer combinators in new and touched code, and refactor to combinators opportunistically when editing nearby code.
- Reference: index of docs available at https://effect.website/llms.txt and a complete API reference at https://effect-ts.github.io/effect/docs/effect or node_modules/effect/dist/dts/...

## Web UI

- The web UI has migrated off Handlebars: pages are now typed **JSX/TSX components** (`preact`, server-rendered via `preact-render-to-string`, see `src/http/ui/view/render.tsx`) rendered inside `Effect`. There is no client-side hydration — components render to static HTML.
- Interactivity is added progressively with **HTMX**. Handlers detect HTMX requests (`isHtmxRequest`, `src/http/ui/helpers/htmx.ts`) and return just the content fragment instead of the full `Layout`-wrapped page.
- Styling is **Tailwind CSS 4** via `@tailwindcss/postcss`, configured in CSS (`src/http/ui/styles/theme.css`: theme colours, class sources, custom utilities), built via `bun run ui:css` (`scripts/build-css.ts`). TW Elements is no longer used/referenced in the codebase - don't reintroduce it without checking with the user first.
- A couple of legacy files still reference `handlebars`/`.hbs` (`src/http/ui/css/service.live.ts`, `src/http/ui/helpers/acl-panel.ts`) — treat these as remnants, not the current pattern, when touching that area.
- HTMX docs are available at https://four.htmx.org/reference
- **Shared components live in `src/http/ui/view/components/`** and are rendered live
  at **`/ui/dev/components`** - check the gallery before hand-writing class strings.
  Foundations sit at the `components/` root (`button.tsx`, `display.tsx` with
  `Card`/`Badge`/`EmptyState`/`Table`/`Alert`, `overlay.tsx`, `page-header.tsx`,
  `pagination.tsx`, `copy.tsx`, `icons.tsx`, `cx.ts`); form primitives in
  `components/form/` (`form.tsx`, `select.tsx`). Scripted controls, each with a
  no-JS fallback, live in
  `components/controls/`: `tag-combobox.tsx` (the default tag control),
  `date-picker.tsx`, `search-picker.tsx`, `rich-text.tsx`; `tag-picker.tsx` is a kept
  `<select>`-based alternative. Their browser halves are in
  `src/http/ui/client/controls/`.
- **The page frame lives in `src/http/ui/view/shell/`**: `layout.tsx`, `nav.tsx`,
  `render.tsx` (the `renderPage`/`renderFragment` entry points), `assets.tsx`.
- The pages under `view/pages/` are fully migrated onto these components: no page
  hand-writes `form-input`/`form-select`/`form-textarea`/`btn`/`badge` any more.
  Use `Field` (label + hint/error, wired by id) around a control wherever the
  control can carry a unique id. Where it cannot - a row cloned from a
  `<template>`, or a dialog sharing the document with another copy of the same
  form - wrap the control in a `<label class="form-group block">` with a
  `<span class="form-label">` instead; `biome.json` lists `TextInput`/`Textarea`/
  `Select`/`FileInput` under `a11y/noLabelWithoutControl`'s `inputComponents` so
  the rule accepts them there. Add any new control component to that list.
- Two deliberate escape hatches remain: `card`/`card-pad` stay raw on elements
  `Card` cannot be (a `<form>` or `<li>` that is itself the padded flex
  container), and `buttonClass` is the exported helper for an element with no
  Button/LinkButton equivalent, such as a `<summary>` trigger.
- Progressive-enhancement contract: `html.js [data-nojs-only]` and
  `html:not(.js) [data-js-only]` hide the inapplicable half. Both rules must stay
  **unlayered** in `src/http/ui/styles/input.css` (unlayered CSS beats
  Tailwind's cascade layers), or Tailwind's display utilities win.
- The scripted controls use `appearance: base-select`. Avoid `<select multiple>` and
  `<select size>` styling - Firefox and Safari do not support those parts yet.
- CSS and client JS are built ahead of time into `src/http/ui/static/` (client JS with
  esbuild), precompressed beside themselves as `.br`/`.zst`/`.gz` by `ui:compress`,
  and read into memory **once at startup**, so a UI change does nothing until
  `bun run ui:assets` runs. `bun run dev` rebuilds and restarts on change; if a change
  appears to have no effect, suspect a stale asset before suspecting the code.
- `src/http/ui/encoded-asset.ts` serves those assets: it negotiates `Accept-Encoding`,
  and gives each coding its own ETag (`"<hash>-br"`) with `Vary: Accept-Encoding`.
- The UI should be progressively enhanced and functional without JavaScript where possible, but can use HTMX for dynamic interactions.
- The UI should use the same DAV APIs as external clients, rather than having separate endpoints or logic for the web UI. This ensures consistency and reduces the amount of code we have to maintain.
- The UI should be designed with accessibility in mind, using semantic HTML and ARIA attributes as needed to ensure it is usable by all users.
- Components should be reusable and composable where possible (see `src/http/ui/view/components/`), to avoid duplication and make it easier to maintain the UI codebase.

## HTTP Server

- The HTTP server is the `HttpListener` service (`src/platform/http-listener.ts`): `Bun.serve` in `http-listener.bun.ts`, `@hono/node-server` in `http-listener.node.ts`. Each runtime has its own entry point (`src/main.bun.ts`, `src/main.node.ts`) that provides its listener; shared code never checks which runtime it is on. The listener hands `handleRequest` a web `Request` and the client IP (not any transport object); we do not use any builtin routing as it is not fit for DAV's architectural style.
- Response compression is the reverse proxy's job (e.g. Envoy's `envoy.filters.http.compressor` with `application/xml` in `content_type` and `disable_on_etag_header: true`, so ETag-bearing GETs keep their strong ETags for `If-Match`); the UI's static assets arrive precompressed. Envoy with `disable_on_etag_header: false` strips the ETag outright rather than weakening it.
- Routing is implemented manually in application code.
- Request handlers must return an `Effect` that resolves to a `Response`.
- The actual request data should not be accessed in any code outside the http edge (e.g. services, repositories). Parse and validate all request data at the edge and convert to well-defined types before passing into business logic (this includes the url path, query parameters, headers, body, etc.).
- Response construction should also happen at the edge; service and repository functions should return well-defined types or tagged unions, not raw `Response` objects. We should be able to up and switch to literally any transport without touching business logic.

## Runtime Isolation

All runtime-specific APIs (`Bun.*`, `node:*` for sockets, file I/O, DNS, paths, process, etc.) must be wrapped behind interfaces defined in a dedicated platform adapter layer (`src/platform/`: `http-listener*.ts`, `tcp.ts` (LMTP), `network-guard.ts` (DNS), `file.ts`, `path.ts`, `process.ts`, `crypto.ts`). Where Bun and Node share an API (`node:net`, `node:fs`, `node:dns`), one implementation serves both; only the HTTP listener has one per runtime. Business logic and domain code must only depend on these interfaces, not on `Bun.*`/`node:*` directly. Web standard APIs (`fetch`, `Request`, `Response`, `URL`, `crypto`, `TextEncoder`, etc.) can be used directly in application code as they are universally available. Password hashing uses argon2id/argon2Verify via `hash-wasm` (portable WASM), PHC-formatted hashes, OWASP-recommended params (64MiB/t=3/p=1), behind `CryptoService`/`CryptoServiceLive` in `src/platform/crypto.ts`.

## Database

- ORM: **Drizzle**, via **`drizzle-orm/effect-postgres`** (`PgDrizzle.makeWithDefaults({ relations })`) layered over **`@effect/sql-pg`**'s `PgClient`, wired as an Effect `Layer`/`Context.Service` in `src/db/client.ts`. This superseded the older plain `drizzle-orm/postgres-js` + `drizzle({ client, schema })` construction — don't reintroduce that pattern. The relational API is driven by a `relations` object (`src/db/drizzle/relations.ts`), not a `schema` object.
  - `@effect/sql-pg` 4.x is its own client speaking Postgres' **binary** protocol (not node-postgres). It prepares and caches statements itself (`preparedStatementCacheSize`), and decodes `timestamp` to a `Date` carrying the wall time in UTC fields, `date` to text and `bytea` to `Uint8Array`. Types it has no codec for (our `dav_datetime` composite) and types whose decoded shape the schema does not read (`interval`) get codecs in `src/db/pg-types.ts`, registered on the client's `PgTypes.Registry`; the composite's OIDs are looked up at connect time.
  - `PgClient` itself _is_ used directly: the WebDAV-Push and iMIP outbox workers call `PgClient.listen` (via `src/db/listen.ts`), which Drizzle does not surface. Each LISTEN holds one pool connection for the process lifetime, and the pool is sized for them. `DatabaseClientLive` therefore requires `PgClient` rather than providing its own, so `src/layers.ts` can build one pool for both.
  - The `postgres` npm package is only used by `scripts/db-reset.ts`.
  - `runDbQuery` (`src/db/query.ts`) is the entry point for every Drizzle builder. `runDbRaw` is the escape hatch for statements Drizzle models as raw SQL (`db.execute`), which carry no `.toSQL()` — session settings and advisory locks.
  - The plain `postgres({ client, schema })` pattern does still show up in test setup (`src/testing/pglite.ts`, using PGlite for test migrations) — that's a test-only concern, not the production client shape.
- All queries go through Drizzle; no raw SQL strings outside of Drizzle's `sql` template tag.
- Schema is defined in `src/db/drizzle/schema/`, one file per concern (e.g. `acl.ts`, `auth.ts`, `cal.ts`, `card.ts`, `dav.ts`, `principal.ts`, `user.ts`, `groups.ts`, `session.ts`, `share-link.ts`, `oidc-login.ts`, `email-credential.ts`, `external-calendar.ts`, `bulk-job.ts`, `types.ts` for shared codecs) plus an `index.ts` that re-exports them for Drizzle's schema wiring.
- Migrations live in `src/db/drizzle/migrations/` (timestamped directories), managed by drizzle-kit via `drizzle.config.ts`: `bun run migrations:gen` to generate, `bun run migrations:run` to apply. The server applies them itself at startup (`src/db/migrate.ts`, drizzle-orm's runtime migrator, same `drizzle.__drizzle_migrations` journal), from `MIGRATIONS_DIR` when it runs as a compiled executable.
- Wrap Drizzle operations in `Effect` (map results, map errors to typed variants).

## Dates and Times

- Use the **Temporal API** for all date/time logic (`Temporal.PlainDate`, `Temporal.ZonedDateTime`, etc.).
- Server code uses the runtime's **native global `Temporal`** (Bun and Node 26 both ship it); do not import a polyfill there. Only browser code under `src/http/ui/client/` imports `Temporal` from **`temporal-polyfill`**, since not every browser has it natively. `rrule-temporal` (2.x, which uses the native `Temporal` when present) is used for RRULE handling.
- Do not use `Date`, `Date.now()`, or `new Date()` in application code. There are currently no violations in `src/`.
- **Floating time (RFC 5545 form 1) is the storage stance.** Events written by this
  server keep `DTSTART`/`DTEND` floating: no `TZID`, no `Z` (see
  `src/services/cal-edit/build-vevent.ts`). Do not "fix" this by pinning a zone at
  write time - it is deliberate, and an `UNTIL` must match `DTSTART`'s form
  (RFC 5545 section 3.3.10), so it stays floating too.
- **Resolving a floating value is the caller's decision, and is always explicit.**
  `src/data/icalendar/resolve-floating.ts` turns a floating or DATE value into an
  `Instant` given a `ResolutionZone` (a branded, validated TZID; unknown zones fall
  back to UTC rather than throwing). Every helper that produces an `Instant` from a
  component - `ir-helpers.ts`, `recurrence-check.ts`, `filter-cal.ts`,
  `calendar-data.ts` - takes that zone as a required parameter. Never reintroduce a
  hardcoded `"UTC"` at those sites.
- **Which zone to use is fixed by RFC 4791 section 7.3**, applied by
  `src/data/icalendar/calendar-zone.ts`: the request's `CALDAV:timezone` (or RFC 7809
  `CALDAV:timezone-id`), else the collection's `CALDAV:calendar-timezone`
  (`dav.timezone_tzid`), else UTC. Resolve it once at the edge and thread it down.
- `cal_index` is maintained by the `maintain_cal_index_on_instance_change` SQL
  trigger, which pins every local value to UTC: DATE at UTC midnight, floating
  DATE-TIME at its wall time. A NULL `dtstart_utc` therefore means the component
  has **no** DTSTART (a VTODO with only DUE, a VFREEBUSY without one), not that it
  was floating - do not reintroduce NULL for floating values, because the RRULE
  bucket narrowing computes offsets _from_ `dtstart_utc` and a NULL there makes the
  whole clause NULL, silently dropping the series.
  It is only ever a **pre-filter superset** - the exact check happens in memory - so
  a non-UTC zone widens the scanned window (`zonePaddedRange` in
  `src/services/cal-index/repository.live.ts`) instead of reindexing.
- An all-day (`DATE`-valued `DTSTART`) event with no `DTEND`/`DURATION` lasts
  **one day**, not zero (RFC 5545 section 3.6.1). `effectiveDtend` applies this,
  counting the day on the resolution zone's calendar so a DST day is still one
  day. `build-vevent.ts` emits this shape whenever the form's end field is blank.
- Outbound iMIP invitations are the one place floating values are anchored before
  leaving the server (`src/services/imip/build-message.ts`): a floating time would
  otherwise be read as the _recipient's_ local time.
- Store timestamps as timestamptz in the database; parse them back to Temporal objects at the DB boundary via custom codecs in `src/db/drizzle/schema/types.ts` (`timestampTz`, `timestampStr`). Note these codecs explicitly handle both `string` and `Date` driver values (`fromDriver(value: Date | string)`) — the underlying `@effect/sql-pg` driver does not guarantee raw-string-only delivery the way the old `drizzle-orm/postgres-js` "transparent parser" setup did, so don't assume the value is always a string without checking.

## XML

- JS doesn't deal with XML well, so we parse XML using fast-xml-parser (`src/http/dav/xml/parser.ts`, `builder.ts`) and then do things like validation, etc.
- This is wrapped as plain `Effect`-returning functions (`parseXml`, `readXmlBody`), not an `Effect.Service`/`Context.Service` — the parser/builder have no dependencies worth injecting, so they're deliberately kept as free functions using `Effect.try`/`Effect.tryPromise`, mapping failures to `XmlParseError`/`DavError`.
- Clark-notation namespacing lives in `src/http/dav/xml/clark.ts`; multistatus response building in `src/http/dav/xml/multistatus.ts`; namespace constants in `src/http/dav/xml/ns.ts`.

## DAV Entity Identity

- DAV entities (`davCollection`, `davInstance`, etc.) can be addressed by either **slug** or **UUID**.
- **Slugs must be resolved to UUIDs at the edge** (request parsing / routing layer) before entering any business logic.
- All internal code deals exclusively with UUIDs. Never pass a raw slug string into a service or repository function.

## DAV URL and href policy

- Both slug-based and UUID-based paths are accepted for every DAV resource; slugs are resolved to UUIDs inside `parseDavPath` (`src/http/dav/router.ts`) before any handler sees them.
- `ResolvedDavPath` (`src/domain/types/path.ts`) is a discriminated union keyed by `kind` (`"wellknown" | "root" | ...`), not a single flat shape — each variant carries its own fields, but the relevant ones still carry the URL-decoded path segments exactly as the client sent them (principal/collection/instance) alongside resolved UUID fields. Handlers use the seg fields when constructing hrefs so that response URLs mirror what the client used.
- **Response `<href>` construction** (priority: satisfy the client; prefer UUIDs only where they don't):
  - For a resource the client directly addressed (depth:0), the href uses the seg values from the path (slug or UUID, whatever the client sent).
  - For **member-enumeration** responses — depth:1 PROPFIND members, and the `calendar-query` / `addressbook-query` / `sync-collection` REPORTs — each member href uses the resource's **stored slug** (falling back to its UUID only if the slug is empty). Clients (e.g. python-caldav) match list/search/sync results against the URL they created the resource at, so the href must mirror that slug. Both slug and UUID still resolve on input, so this never breaks subsequent per-resource requests.
  - `calendar-multiget` / `addressbook-multiget` mirror the request href verbatim.
  - Member-href slugs are percent-encoded via `encodeSegment` (`src/http/dav/encode-segment.ts`) because object names may contain `@` etc. (see `isValidInstanceSlug`).
  - **Link-reference** properties that clients merely follow rather than match — `calendar-home-set`, `addressbook-home-set`, `principal-URL`, `current-user-principal`, `owner`, `schedule-inbox-URL`/`schedule-outbox-URL`, `schedule-default-calendar-URL`, `group-membership` — keep UUID-based hrefs (stable, and the client never compares them to a creation URL).
  - MKCOL/MKCALENDAR/MKADDRESSBOOK `Location` headers: the principal seg is mirrored from the request, and the new collection's slug is used (since that is what the client named it).

## WebDAV-Push

Implements `draft-bitfire-webdav-push-00` (vendored at
`documentation/rfcs/draft-bitfire-webdav-push-00.txt`, with RFCs 8030/8291/8292),
which is what DAVx5 speaks. `webdav-push` is advertised in the `DAV:` header.

- **Change detection is a Postgres trigger, not application code.** `dav_instance`
  is written from ~20 call sites, five of which never touch the HTTP stack (iMIP
  over LMTP, external-calendar sync, the birthday generator, bulk jobs, trash
  restore). The triggers in the `20260922140000_push_triggers` migration insert
  into `push_outbox` and `pg_notify('shuriken_push')`. Never add a parallel
  application-level notify path; add the write and the trigger covers it.
- **Topics are derived, not stored**: `base64url(HMAC-SHA256(topicKey, "<type>:<id>"))`
  truncated to 16 bytes (`src/services/push/topic.ts`). Stable, opaque, no backfill,
  and short enough for Web Push's 32-char `Topic` header. The topic key is written
  once and never rotated - changing it would silently change every topic on the server.
- **A push resource is addressed as `(resource_type, resource_id)`** everywhere it is
  persisted. Collection homes carry the namespace in the type (`home-cal`,
  `home-card`, ...) so the pair stays a two-tuple. `src/services/push/resource.ts`
  owns that mapping and the capability table that drives both the
  `supported-triggers` property and the section 3.1 downgrade rules.
- **`Push-Dont-Notify`** (section 4.2) reaches the trigger through the
  transaction-local GUC `shuriken.push_dont_notify`, set by
  `withPushSuppression` (`src/http/dav/push-dont-notify.ts`) after filtering the
  named registrations by ownership. `set_config(..., true)` is transaction-scoped,
  so it is safe on a pooled connection.
- **The outbox claim is per resource, not per row** - a transaction-scoped advisory
  lock, so a resource's pending changes always merge into one message even with
  several replicas draining. Delivery happens after the commit, which makes it
  at-most-once; section 1 requires clients to keep polling anyway.
- **`PgClient` is in the context** (`InfraLayer`), because the push listener needs
  `listen` and Drizzle does not expose it. Drizzle and the listener share one pool.
- Crypto (`src/services/push/webpush/`) is Web Crypto only, no dependency. The
  RFC 8291 section 5 and RFC 8292 section 2.4 vectors are asserted in unit tests;
  keep them passing.
- Push preconditions live in `src/domain/errors.ts` as `PushPrecondition` with a
  `PUSH:` prefix, expanded by the router's 403 renderer alongside `DAV:`/`CALDAV:`.
- **VAPID tokens are cached per push service**, not per message: `makeVapidSigner`
  imports the signing key once and holds one token per audience until an hour
  before it expires. Tracing the delivery path showed a PKCS#8 import plus a
  fresh ES256 signature on every message, about 29% of delivery time, for a
  token that is valid for 12 hours and varies only by push-service origin.
- **Push tests all run against PGlite, never real Postgres.** PGlite is
  single-connection, so the concurrent-claim tests prove the claim SQL never
  double-claims or drops rows but do not exercise the advisory lock's skip
  path; and `PgClient.listen` / `PgliteClient.listen` are separate
  implementations, so the listener has only run against the latter. Delivery to
  a real push service is likewise unverified.
- `uuidv7_created_at(uuid)` (see the `20260922160000_uuidv7_created_at`
  migration) exposes the creation instant a uuidv7 key already encodes, so the
  push tables can age rows without a redundant `created_at` column.
- `src/services/push/e2e.integration.test.ts` drives the whole loop with nothing
  stubbed but the socket: register over HTTP, mutate over HTTP, and the
  notification finds its own way out through the trigger, NOTIFY, the listener
  fiber, the debounce and the drain. PGlite implements LISTEN/NOTIFY, including
  from inside a trigger, so the listener runs for real in tests. The socket hop
  is covered separately in `transport.integration.test.ts`.

## Repository Layout

Top level: `src/` (app code), `documentation/rfcs/` (RFC/spec reference material only - see Documentation section), `scripts/` (CSS build, DB reset/seed), `docker/` + `helm/` (deployment), `external-test-suite/` (litmus, caldav-server-tester, python-caldav conformance suites run against a live server), `TODO.md` (planning notes). Entry points: `src/main.bun.ts`/`src/main.node.ts` (per-runtime, provide the `HttpListener`), `src/cli.ts` (commands: migrate, then serve), `src/server.ts` (`ServerLayer`: startup tasks and listeners), `src/startup.ts` (auth/startup tasks, e.g. first-boot admin password), `src/config.ts` (`AppConfigService`/`AppConfigLive`), `src/layers.ts` (top-level `AppLayer` composition).

### `src/http/` — HTTP edge and routing

- `router.ts` — top-level dispatch to the DAV/UI/feed/metrics/timezones sub-routers; also `context.ts`, `cookie.ts`, `forwarded-url.ts`, `trusted-proxy.ts`, `status.ts`, `smtp-headers-*.ts` (shared HTTP utilities).
- `src/http/dav/` — the WebDAV/CalDAV/CardDAV protocol engine. `router.ts` (dispatch + `parseDavPath`), `encode-segment.ts`; `methods/` has one file per HTTP verb (`propfind.ts`, `proppatch.ts`, `mkcol.ts`, `get.ts`, `delete.ts`, `copy.ts`/`copy-move.ts`, `move.ts`, `options.ts`, `acl.ts`, `instance-props.ts`) plus `report.ts` + `report/sync-collection.ts` (RFC 6578 sync-collection, calendar-query/addressbook-query); `methods/groups/` holds group-specific PROPFIND/PROPPATCH/MKCOL/member-put/member-delete; `xml/` holds the parser/builder (see XML section above), `clark.ts` (Clark-notation namespacing), `multistatus.ts`, `ns.ts`. Tests for this area live in `src/http/dav/__tests__/`.
- `src/http/ui/` — the web UI (see Web UI section). `handlers/` — one subdir per feature (auth, calendar, contacts, collections, groups, feeds, instances, profile, subscriptions, tasks, trash, users); `api/` — JSON API endpoints mirroring the handlers (incl. `acl/`); `view/` — JSX/TSX templates, split into `components/` (reusable, with `form/` and `controls/` subfolders), `shell/` (`layout.tsx`, `nav.tsx`, `render.tsx`, `assets.tsx`) and `pages/`; `client/` — client-side JS bundled at build time (`calendar.client.ts`, `reorder.client.ts`, `compile.ts`); `css/`/`styles/`/`static/` — Tailwind + static assets; `page-cache/` — response caching.
- `src/http/feed/`, `src/http/metrics/`, `src/http/timezones/` — small single-purpose routes (iCal feed export, Prometheus metrics, timezone data).

### `src/auth/` and related services — authentication

- `src/auth/` — `service.ts`, `layers/basic.ts`, `layers/single-user.ts`, `layers/composite.ts` (the `CompositeAuthLayer`, see Auth section).
- `src/services/oidc/` — `service.ts`/`service.live.ts`, `map-user.ts` (identity linking), `role-mapping.ts`, `error.ts`.
- `src/services/session/` — session/token management: `token.ts`, `repository.ts`, `oidc-login-repository.ts`, `cleanup.live.ts`.

### `src/services/` — one directory per domain aggregate

Each generally follows a `service.ts`/`service.live.ts` + `repository.ts`/`repository.live.ts` pattern. Notable ones beyond auth/session above:

- `acl/` — WebDAV ACL (RFC 3744), incl. an `allow-all` permissive-mode implementation.
- `scheduling/` and `imip/` — CalDAV Scheduling (RFC 6638) / iTIP: outbound message building and dispatch, inbound handling via an LMTP server (`imip/lmtp-server.ts`, `lmtp-protocol.ts`) for receiving iMIP mail, `event-hook.ts`.
- `push/` — WebDAV-Push (see the WebDAV-Push section): `resource.ts`/`topic.ts`/`capabilities`, `register.ts`, `message.ts`, `drain.ts`, `delivery.ts` (with the `PushTransport` seam), `worker.live.ts`, `webpush/` (RFC 8291 encryption, RFC 8292 VAPID).
- `principal`, `collection`, `entity`/`component`/`domain-entity` (generic CalDAV/CardDAV object storage), `cal-index`/`card-index` (query indexes), `card-merge`/`contact-merge`, `contact-cleanup`, `group`, `user`, `role`, `provisioning`, `share-link`, `app-password`, `email-credential`, `external-calendar`, `feed`, `birthday`, `bulk-job`, `tombstone`, `trash`, `mailer`, `timezone`, `instance`.

### Other top-level `src/` directories

- `src/data/` — format codecs, protocol-agnostic: `icalendar/` (RFC 5545 + `recurrence/` RRULE engine, `freebusy.ts`, `timezone.ts`), `vcard/` (RFC 6350 + `vcard21.ts` legacy support), shared `component-tree.ts`, `content-line.ts`, `ir.ts` (intermediate representation), `etag.ts`, `base64url.ts`, `bytes.ts` (`CryptoBytes`, the `Uint8Array<ArrayBuffer>` shape Web Crypto requires), `http-date.ts` (IMF-fixdate, formatted and parsed on Temporal).
- `src/db/` — see Database section: `client.ts`, `query.ts`, `transaction.ts`, `drizzle/schema/`, `drizzle/migrations/`, `drizzle/relations.ts`.
- `src/domain/` — core domain types/errors: `errors.ts`, `ids.ts`, `calendar-color.ts`, `virtual-resources.ts`; `types/` (`calendar.ts`, `contact.ts`, `dav.ts`, `path.ts`, `collection-namespace.ts`, `strings.ts`).
- `src/platform/` — runtime isolation layer (see Runtime Isolation section): `crypto.ts`, `file.ts`, `network-guard.ts` (SSRF defence for outbound fetches to user-supplied URLs).
- `src/observability/` — `metrics.ts`, `prometheus.ts`.
- `src/testing/` — test helpers/fixtures: `pglite.ts` (PGlite-backed test DB), `factories.ts`, `env.ts`, `__fixtures__/dav-gists/`, `script-runner/`.

## Coding Principles

### Make Invalid State Unrepresentable

- Prefer branded/opaque types and tagged unions over plain strings or numbers for domain concepts (e.g. `CollectionId`, `PrincipalId`, `EntityType`).
- Use `Schema` nominal types or `Brand` from `effect` to distinguish UUIDs of different entity types at the type level.
- Avoid stringly-typed APIs; use enums, union literals, or branded types instead.
- Parse and validate all external input (HTTP requests, DB results) at the boundary and convert to well-defined types before passing into business logic.
- Types that can have multiple shapes should be tagged unions or take advantage of effect
- String template types are a great tool to avoid the cost of parsing/formatting strings, while still enforcing type safety.

### Separation of Concerns

- Layers: **HTTP edge** → **routing** → **service/use-case** → **repository** → **DB**.
- No layer reaches across more than one level.
- Platform-specific code stays in `src/platform/`; domain code has zero `Bun.*`/`node:*` runtime imports.

### DRY

- Extract repeated logic into shared utilities or Effect pipelines.
- Do not duplicate schema definitions; derive types from Drizzle schema or Effect Schema where possible.
- Do not rely on a string being parsed or created the same way in multiple places; always parse to a well-defined type at the boundary and then work with that type internally, emitting strings only when necessary for output.

### Logging and Traceability

- Use Effect's `Logger` for structured logging — never `console.log` in application code.
- Attach a `requestId` (or trace ID) to every request and propagate it via Effect's `FiberRef` or a `Span`.
- Log at entry and exit of service boundaries with enough context to reconstruct what happened.
- The `dav_shadow` table exists specifically for verifying integrity. It should not be used for any other purpose, and will likely be removed in the future once we know we can trust the codebase.

### Project structure

- No barrel files (they encourage bad import practices and make it easy to accidentally create circular dependencies)
  - Most `src/services/*/index.ts` files are _not_ barrels despite the name — they double as Effect Layer-composition modules (pre-wired `*DomainLayer` constants) alongside re-exports, which is the intended pattern, not a violation.
  - `src/domain/types/index.ts` is a genuine pure re-export barrel with no Layer logic — this is a known violation of this rule; flag it to the user before assuming it should just be deleted, since callers may depend on the aggregated import path.
  - `src/db/drizzle/schema/index.ts` re-exports all schema files for Drizzle's schema-object wiring — this is required by Drizzle's API shape, not a violation.
- Many small files over fewer large ones; keep well defined boundaries between modules and codebase areas
- **Always prefer refactoring when it improves code quality**

## Documentation

- RFC plain-text copies live in `documentation/rfcs/`. Consult these before implementing any DAV/CalDAV/CardDAV behaviour.
- There is currently no `documentation/planning/` directory — planning/TODO-style notes live in `TODO.md` at the repo root instead. If you create planning documents, ask the user where they'd like them kept before assuming `documentation/planning/`.
- Key RFCs in scope: 4918 (WebDAV), 4791 (CalDAV), 6352 (CardDAV), 3744 (ACL), 6638 (scheduling/iTIP), 6578 (sync), 5545 (iCalendar), 6350 (vCard), 8030/8291/8292 (Web Push), `draft-bitfire-webdav-push-00`, and others in `documentation/rfcs/`.
- An index with descriptions and a dependency map is at `documentation/rfcs/index.md`.

## Testing

- **Test runner**: **Vitest**, on both runtimes (`vitest.config.ts`, projects `unit` and `integration`). `bun run test:unit` runs `*.unit.test.ts` without `.env` (Bun would otherwise load it into every worker); `bun run test:integration` runs `*.integration.test.ts` with it; `test:node:unit`/`test:node:integration` run the same under Node. Tests import `describe`/`it`/`beforeAll`/`expect` from `"vitest"`. Never use Jest, `bun test`, `node:test` or any other runner. Assert inside `it` blocks; a shared helper returns data to assert on (e.g. `stepFailures` from the script runner) rather than calling `expect` itself.
- Test files live alongside the code they test, named `*.unit.test.ts` or `*.integration.test.ts` — there are no plain `*.test.ts` files in the repo, this naming is enforced everywhere including files under `__tests__/` folders (e.g. `src/http/dav/__tests__/`).

### Testability via Effect's Requirements System

- Every service, repository, and use-case must declare all its dependencies as Effect requirements (`R` type parameter) rather than importing concrete implementations.
- This means any dependency (database, HTTP client, clock, file system, etc.) can be substituted by providing a different `Layer` in tests — no monkey-patching, no module mocking.
- Example: a repository that depends on a `DatabaseService` is provided a real `DatabaseLayer` in integration tests and an in-memory `TestDatabaseLayer` in unit tests, with zero changes to the repository code.
- Never use `Effect.provide` with concrete implementations inside business logic; that is the test or application entry point's job.

### Unit Tests

- Provide lightweight in-memory test layers for all services and repositories.
- Test a single unit of logic in isolation; its dependencies should be test doubles supplied via `Layer`.
- Avoid touching the network, file system, or database in unit tests — use test layers instead.
- Use `Effect.runPromise` (or `Effect.runSync` where appropriate) to execute effects under test.

### Integration Tests

- Integration tests may use a real database (test schema / isolated connection) and real infrastructure.
- Use `Layer` composition to wire up real implementations end-to-end.
- Keep integration tests clearly separated from unit tests (e.g. by file name convention `*.integration.test.ts` or a dedicated directory).

### General Guidelines

- Design all services with an interface (`Context.Service`) and at least one test implementation from the start.
- Avoid side effects in constructors or module-level code; initialize everything through Effect so tests can control lifecycle.
- Prefer small, focused tests over large scenario tests; a failing test should point directly to the broken unit.
- Test files should be named `{name}.{type}.test.ts` (e.g. `user/repository.integration.test.ts` would be an integration test for the user repository).

## Auth

- There are three auth methods: single-user, basic auth, and OIDC.
- Single-user mode is a special mode where auth is disabled and all requests are treated as a single user (set `AUTO_LOGIN`). This is useful for development and testing.
- Basic auth requires a username and password to be sent with each request. The server validates the credentials against the `auth_user` table and identifies the user. Two credential kinds are accepted: `local` (a password set in-app, matched by the username) and `app_password` (a per-device secret matched by the owner's principal slug **or** the credential's generated username).
- OIDC drives the web UI: the browser runs the authorization-code (PKCE) flow against the configured provider (`OIDC_*` config) and the server issues an opaque, DB-backed session cookie. Identities are keyed by `<issuer>|<sub>` in `auth_user`, linked to an existing user by verified email or auto-provisioned on first login. DAV clients never do OIDC — OIDC users generate **app passwords** (managed at `/ui/profile/app-passwords`) to connect their CalDAV/CardDAV clients over Basic auth.
- Optional OIDC role sync: when `OIDC_GROUPS_CLAIM` (an ID-token array claim) and `OIDC_ROLE_MAP` (JSON group→role) are both set, the user's `role` is re-applied from the IdP on every login (highest-privilege match wins; no match → default role). See `src/services/oidc/role-mapping.ts`.
- The composite auth layer runs, in order: AUTO_LOGIN → session cookie → Basic auth. Session validation is a method inside `CompositeAuthLayer`; the OIDC login/callback/logout routes live at the UI edge (`/ui/auth/*`).
- `TRUSTED_PROXIES` is **not** an auth method — it gates `X-Forwarded-*` URL reconstruction and SMTP credential override headers (see `src/http/trusted-proxy.ts`).
- (Proxy auth, where a reverse proxy injected an `X-Remote-User` header, was removed in favour of OIDC.)

## Comments

- Most non-trivial functions should have a comment
- Comments should not be overly verbose
- Comments should not refer to events that occurred in the past (e.g., "this was added to fix bug X"). Instead they should describe the function of the code
- Any text not strictly necessary for understanding the code should not be there
- Single line comments should be added inline with code over large comment blocks, where possible
- Never word wrap comments yourself. If that's in a language's style, the formatter will do so. Word wrapping makes diffs ugly and editing hard
- Comments that can be made single line should be single line, not block comments, and should not be punctuated into complete sentences
- Files should not have header comments, other than the SPDX header
- A brief README.md in some directories is acceptable, but it should be terse and clean with minimal markup. The same rules with regard to what goes in a comment apply

Don't justify code or explain why you wrote it, comments exist for the reader to understand the code. Not your state of mind.

## SPDX

- The project is licensed `AGPL-3.0-or-later` and follows the [REUSE](https://reuse.software) spec. `bun run reuse` runs `reuse lint` (installed via `mise.toml`); it must pass.
- Every new file starts with this header, in the file's comment syntax, after any shebang:

  ```
  // SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
  // SPDX-License-Identifier: AGPL-3.0-or-later
  ```
- Helm templates use `{{- /* ... */ -}}` so the header never reaches rendered output. Docusaurus docs carry it as `#` YAML comments inside the front matter.
- Files that cannot hold a comment (JSON, lockfiles, binaries, generated snapshots) are covered by a glob in `REUSE.toml` instead.
- Third-party files are never edited to add a header. Annotate them in `REUSE.toml` with their real copyright holder and license, adding the license text to `LICENSES/`.
- Docs that embed a source file via `remark-code-import` skip its header with a line range (`file=<rootDir>/path#L4-`).
