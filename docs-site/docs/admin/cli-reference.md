---

# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>

# SPDX-License-Identifier: AGPL-3.0-or-later

## sidebar_position: 12

# Quick command reference

The most operationally relevant scripts, all run via `bun run <name>`.
This is the live script list from
[`package.json`](https://github.com/jthoward64/shuriken/blob/main/package.json):

```json title="package.json" file=<rootDir>/package.json#L10-L40
```

The ones you'll use most as an operator:

- `bun run start` - apply pending migrations, then run the server; the
  image's executable does the same with no arguments (`shuriken migrate`
  only migrates, `shuriken serve` only serves).
- `bun run migrations:run` - apply pending database migrations with
  drizzle-kit.
- `bun run db:reset` — **destructive**, dev/test only; see
  [Database operations](./database).
- `bun run db:seed` — populate realistic sample data; see
  [Database operations](./database).
