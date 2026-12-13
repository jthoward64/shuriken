// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { PgClient } from "@effect/sql-pg";
import { migrate } from "drizzle-orm/effect-postgres/migrator";
import { Effect, Layer, Option } from "effect";
import { AppConfigService } from "#src/config.ts";
import { fromFileUrl, resolve } from "#src/platform/path.ts";
import { DatabaseClient, DatabaseClientLive } from "./client.ts";

const DERIVED_MIGRATIONS_DIR = fromFileUrl(
	new URL("drizzle/migrations", import.meta.url),
);

// A bare client: PgClientLive registers codecs for types the migrations have yet to create
const MigrationClientLive = Layer.unwrap(
	Effect.map(AppConfigService, ({ database: { url } }) =>
		PgClient.layer({ url, applicationName: "shuriken-migrate" }),
	),
);
/** DatabaseClient for migrating, over its own bare client */
export const MigrationDatabaseLive = DatabaseClientLive.pipe(
	Layer.provide(MigrationClientLive),
);

/** Applies every migration the database has not recorded, in one transaction */
export const migrateDatabase = Effect.gen(function* () {
	const { database } = yield* AppConfigService;
	const migrationsFolder = Option.match(database.migrationsDir, {
		onSome: (dir) => resolve(dir),
		onNone: () => DERIVED_MIGRATIONS_DIR,
	});
	const db = yield* DatabaseClient;
	yield* migrate(db, { migrationsFolder });
	yield* Effect.logInfo("migrations applied", { migrationsFolder });
});
