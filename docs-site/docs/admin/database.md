---

# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>

# SPDX-License-Identifier: AGPL-3.0-or-later

## sidebar_position: 3

# Database operations

| Task                 | Command                  | Notes                                                                                                                                                                                                                                                                                                                               |
| -------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Apply migrations     | `bun run migrations:run` | `drizzle-kit migrate`; idempotent, safe to re-run. The server also applies pending migrations itself whenever it starts without arguments.                                                                                                                                                                                          |
| Generate a migration | `bun run migrations:gen` | Dev-time only, after changing `src/db/drizzle/schema/`.                                                                                                                                                                                                                                                                             |
| Reset the database   | `bun run db:reset`       | **Destructive.** Drops both the `public` schema _and_ the `drizzle` migration-journal schema, then recreates `public`, then re-runs migrations. Dropping only `public` would leave drizzle's journal intact, tricking it into thinking migrations are already applied. Dev/test only.                                               |
| Seed sample data     | `bun run db:seed`        | Populates a large, realistic dataset (users with basic-auth + one app password each, calendars/address books full of events/contacts, groups, sharing) via the real Effect service layer — a good smoke test. Assumes a fresh, already-migrated database. Scale knobs are env vars in `scripts/seed/config.ts` (e.g. `SEED_USERS`). |
| Browse the database  | `bun run studio`         | `drizzle-kit studio` — dev-only DB GUI.                                                                                                                                                                                                                                                                                             |

Connect with a single `DATABASE_URL` connection string:
`postgresql://user:pass@host:5432/db`.
