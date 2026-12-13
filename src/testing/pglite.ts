// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PgClient } from "@effect/sql-pg";
import { PgliteClient } from "@effect/sql-pglite";
import { MemoryFS, PGlite, type PGliteInterface } from "@electric-sql/pglite";
import { icuDataDir } from "@electric-sql/pglite-icu-full";
import { makeWithDefaults } from "drizzle-orm/effect-postgres";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { type Context, Effect, Layer } from "effect";
import { DatabaseClient } from "#src/db/client.ts";
import { relations } from "#src/db/drizzle/relations.ts";
import { traced } from "#src/observability/traced.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_FOLDER = resolve(HERE, "../db/drizzle/migrations");
// PGlite's WASM declares an initial memory of 2048 pages (128 MiB); the
// imported memory must be at least that large or V8 rejects instantiation
// with a LinkError.
const INITIAL_MEMORY = 134_217_728; // 128 MiB
const DUMP_PATH = resolve(HERE, "test-db-cache.tar.gz");
// Postgres type OID of `timestamp` (without time zone)
const TIMESTAMP_OID = 1114;

// Every instance is built with these; PGlite `clone()` keeps only the data dir
const instanceOptions = async () => ({
	relaxedDurability: true,
	initialMemory: INITIAL_MEMORY,
	icuDataDir: await icuDataDir(),
	// `timestamp` stays text, as production's pg-types yields its wall time; PGlite would otherwise build a local-zone Date
	parsers: { [TIMESTAMP_OID]: (value: string) => value },
});

let needGenerateDump = false;
async function makePgLiteInstance(): Promise<PGlite> {
	const memoryFs = new MemoryFS();
	const dumpData = await readFile(DUMP_PATH)
		.then((buf) => new Blob([new Uint8Array(buf)]))
		.catch((): Blob | undefined => {
			needGenerateDump = true;
			return undefined;
		});
	const pg = await PGlite.create({
		fs: memoryFs,
		loadDataDir: dumpData,
		...(await instanceOptions()),
	});
	if (dumpData !== undefined && !(await hasEveryMigration(pg))) {
		needGenerateDump = true;
	}

	return pg;
}

// A dump made before the newest migrations; migrating its clone applies only the missing ones
async function hasEveryMigration(pg: PGlite): Promise<boolean> {
	const applied = await pg
		.query<{ n: number }>(
			"select count(*)::int as n from drizzle.__drizzle_migrations",
		)
		.then((r) => r.rows[0]?.n ?? 0)
		.catch(() => 0);
	return (
		applied ===
		readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER }).length
	);
}

let cachedPgLiteInstance: PGlite | undefined;

// Acquire a fresh PGlite instance (cloned from a shared, already-migrated base)
// for one test. The first-ever instance runs the drizzle migrations against a
// raw (promise-based) drizzle client and dumps the migrated data dir to disk so
// subsequent clones load instantly from the cache.
async function acquireClonedInstance(): Promise<PGliteInterface> {
	if (!cachedPgLiteInstance) {
		cachedPgLiteInstance = await makePgLiteInstance();
	}
	const pg = await PGlite.create({
		loadDataDir: await cachedPgLiteInstance.dumpDataDir("none"),
		...(await instanceOptions()),
	});
	if (needGenerateDump) {
		// Raw drizzle client used solely to run migrations one time.
		const migrationDb = drizzle({ client: pg as PGlite, relations });
		await migrate(
			readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER }),
			migrationDb,
			{ migrationsFolder: MIGRATIONS_FOLDER },
		);
		const dump = await pg.dumpDataDir("gzip");
		await writeFile(DUMP_PATH, dump.stream());
		needGenerateDump = false;
		// Reset so the next clone comes from the dump (which has migrations),
		// not from the un-migrated instance that was cached before migration ran.
		cachedPgLiteInstance = undefined;
	}
	return pg;
}

/** Clone and open a migrated PGlite instance for one test layer */
const openClonedInstance = traced("pglite.openClonedInstance")(function* () {
	// @effect-diagnostics-next-line globalErrorInEffectFailure:off
	return yield* Effect.tryPromise({
		try: () => acquireClonedInstance(),
		// @effect-diagnostics-next-line globalErrorInEffectFailure:off
		catch: (e) => new Error(`PGlite setup failed: ${String(e)}`),
	});
});

// ---------------------------------------------------------------------------
// makePgliteDatabaseLayer — provides DatabaseClient backed by an in-memory
// PGlite database, via drizzle's native Effect integration.
//
// effect-postgres requires a `@effect/sql-pg` PgClient; we satisfy that tag
// with a PGlite-backed client from `@effect/sql-pglite` (effect-postgres only
// uses the shared SqlClient surface — `unsafe` / `withTransaction`). That tag
// is also an output of this layer, since the push listener needs `listen`.
// ---------------------------------------------------------------------------
export const makePgliteDatabaseLayer = (): Layer.Layer<
	DatabaseClient | PgClient.PgClient,
	Error
> => {
	// Layer<PgliteClient | SqlClient> over a freshly cloned, migrated instance.
	const pgliteClientLayer = Layer.unwrap(
		Effect.gen(function* () {
			const pg = yield* Effect.acquireRelease(
				openClonedInstance(),
				(instance) => Effect.promise(() => instance.close()),
			);
			return PgliteClient.layer({ liveClient: pg as PGliteInterface });
		}),
	);

	// Expose the PGlite-backed client under the PgClient tag that
	// effect-postgres resolves. The two clients share the SqlClient surface
	// effect-postgres uses; the cast bridges the nominal tag types.
	const pgClientLayer = Layer.provide(
		Layer.effect(
			PgClient.PgClient,
			Effect.map(
				PgliteClient.PgliteClient,
				(client) =>
					client as unknown as Context.Service.Shape<typeof PgClient.PgClient>,
			),
		),
		pgliteClientLayer,
	);

	// provideMerge rather than provide: the WebDAV-Push listener resolves
	// PgClient for LISTEN, and PGlite implements LISTEN/NOTIFY, so exposing the
	// same client lets the delivery fibers run for real in tests.
	return Layer.effect(DatabaseClient, makeWithDefaults({ relations })).pipe(
		Layer.provideMerge(pgClientLayer),
	) as Layer.Layer<DatabaseClient | PgClient.PgClient, Error>;
};
