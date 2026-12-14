<!--
SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
SPDX-License-Identifier: AGPL-3.0-or-later
-->

# shuriken-ts

A CalDAV/CardDAV server implementation in TypeScript, running on [Bun](https://bun.sh) (or Node).

Full documentation (admin & user guides) is published at
[jthoward64.github.io/shuriken](https://jthoward64.github.io/shuriken/),
built from [`docs-site/`](./docs-site).

Tool versions (Bun, Node) are pinned in `mise.toml`; `mise install` sets them up.

To install dependencies:

```bash
npm install
```

To run the server (loads `.env`, applies pending migrations, then serves):

```bash
bun run start
```

Other useful scripts:

```bash
bun run dev            # rebuild UI assets and restart on change
bun run test:unit      # unit tests (test:integration for the rest)
bun run check          # type-check
bun run build          # compile the server into dist/shuriken
```

Git hooks (once per clone) — wires the pre-commit hook via `core.hooksPath`:

```bash
bun run hooks
```

standout features:

- contact deduplciation and cleanup
- very slim web ui (calendar page loads less than 500kb of js/css, 1/5th that compressed)
- web ui works with javascript disabled
- strong caching for DAV and web ui
- oidc support
- embeddable
- ics feeds
- sharing (by collection or by event)
- invitations
- public share links
- web ui uses modern web features in order to reduce the amount of js/css that needs to be loaded, and to make it interactive even with javascript disabled
- all data stored in postgres, no filesystem storage or weird hacks
- experimental support for webdav push
