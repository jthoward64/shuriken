// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { PgClient } from "@effect/sql-pg";
import { makeWithDefaults } from "drizzle-orm/effect-postgres";
import { Context, Effect, Layer, Redacted, type Scope } from "effect";
import { ConnectionError, SqlError } from "effect/unstable/sql/SqlError";
import pg, { type CustomTypesConfig } from "pg";
import { AppConfigService } from "#src/config.ts";
import { relations } from "./drizzle/relations.ts";
import { nameStatements } from "./named-statements.ts";

// ---------------------------------------------------------------------------
// DatabaseClient — Drizzle ORM client as an Effect service, backed by drizzle's
// native Effect integration (`drizzle-orm/effect-postgres`) over `@effect/sql-pg`.
//
// Query builders returned by this `db` are themselves `Effect`s (yield them
// directly — see runDbQuery), so there is no Promise bridging. The underlying
// PgClient owns a postgres.js connection pool built once when the layer is
// constructed and shared across all requests through the ManagedRuntime.
//
// `relations` (see ./drizzle/relations.ts) powers the `db.query.*` relational
// API; it carries no runtime FKs of its own, it only describes the join graph.
//
// Result decoding goes through effect-postgres's codecs into our custom Temporal
// column types (schema/types.ts), whose fromDriver handles both string and Date
// driver values.
// ---------------------------------------------------------------------------

// PgClient (postgres.js pool) built from the configured, Redacted database URL.
// Exported as well as consumed here: the WebDAV-Push listener needs PgClient
// itself for `listen`, which Drizzle does not surface. `acquireForStream`
// defaults to giving LISTEN its own connection, so it never occupies a pool
// slot that queries need.
// node-postgres builds a local-zone Date from DATE and TIMESTAMP values, which moves the stored wall time by the process's UTC offset; as text, the schema codecs read it unchanged
const TEXT_TYPE_OIDS: ReadonlySet<number> = new Set([
	pg.types.builtins.DATE,
	pg.types.builtins.TIMESTAMP,
]);

export const pgTypeParsers: CustomTypesConfig = {
	getTypeParser: ((oid: number, format?: "text" | "binary") =>
		TEXT_TYPE_OIDS.has(oid)
			? (value: string) => value
			: pg.types.getTypeParser(
					oid,
					format,
				)) as CustomTypesConfig["getTypeParser"],
};

// The pool PgClient.make would build, plus named statements (see named-statements.ts)
const acquirePool = (
	url: Redacted.Redacted<string>,
): Effect.Effect<pg.Pool, SqlError, Scope.Scope> =>
	Effect.tryPromise({
		try: async () => {
			const pool = new pg.Pool({
				connectionString: Redacted.value(url),
				application_name: "@effect/sql-pg",
				types: pgTypeParsers,
			});
			pool.on("error", () => undefined); // an unhandled idle-client error would crash the process
			nameStatements(pool);
			await pool.query("SELECT 1");
			return pool;
		},
		catch: (cause) =>
			new SqlError({
				reason: new ConnectionError({
					cause,
					message: "PgClient: Failed to connect",
					operation: "connect",
				}),
			}),
	}).pipe(
		Effect.tap((pool) =>
			Effect.addFinalizer(() => Effect.promise(() => pool.end())),
		),
	);

export const PgClientLive = Layer.unwrap(
	Effect.gen(function* () {
		const {
			database: { url },
		} = yield* AppConfigService;
		return PgClient.layerFrom(
			PgClient.fromPool({ acquire: acquirePool(url), types: pgTypeParsers }),
		);
	}),
);

export class DatabaseClient extends Context.Service<DatabaseClient>()(
	"DatabaseClient",
	{
		// makeWithDefaults provides no-op EffectLogger/EffectCache; only PgClient
		// remains as a requirement, satisfied by PgClientLive below.
		make: makeWithDefaults({ relations }),
	},
) {}

// Deliberately NOT pre-provided with PgClientLive: the WebDAV-Push listener
// needs the same PgClient for LISTEN, and composing both against one instance
// in src/layers.ts keeps them on a single connection pool.
export const DatabaseClientLive = Layer.effect(
	DatabaseClient,
	DatabaseClient.make,
);

// The concrete Drizzle DB type, derived from the service's resolved shape so it
// always matches what `yield* DatabaseClient` produces (avoids drift between a
// hand-written type and Drizzle's inferred relations-aware database type).
export type DbClient = Context.Service.Shape<typeof DatabaseClient>;
