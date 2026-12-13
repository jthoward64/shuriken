// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// biome-ignore-all lint/plugin: plain CLI script with no Effect; the linteffect rules flag its try/catch and JSON use regardless
// ---------------------------------------------------------------------------
// db-reset — wipe the application database back to an empty state.
//
// Why this exists: drizzle-kit records applied migrations in its own
// `drizzle` schema. Dropping just `public` (the obvious thing to do during
// dev) leaves that journal intact, so the next `deno task migrations:run`
// happily reports "all migrations applied" without creating any tables, and
// the server then crashes on the first query against a non-existent
// `principal`/`dav_collection`/etc. table.
//
// This script drops BOTH schemas, recreates `public`, and is invoked as
// `deno task db:reset`. Pair with `deno task migrations:run` for a fresh DB.
// ---------------------------------------------------------------------------

import process from "node:process";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
	console.error("db:reset: DATABASE_URL is not set");
	process.exit(1);
}

const sql = postgres(url, { max: 1 });

try {
	// Both drops are idempotent (`if exists`). The order doesn't matter — we
	// recreate `public` last so it's there for the migration runner.
	await sql`drop schema if exists drizzle cascade`;
	await sql`drop schema if exists public cascade`;
	await sql`create schema public`;
	console.log("db:reset: dropped drizzle + public schemas, recreated public");
} catch (err) {
	console.error("db:reset failed:", err);
	await sql.end();
	process.exit(1);
}

await sql.end();
