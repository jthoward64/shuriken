// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { PgClient } from "@effect/sql-pg";
import { makeWithDefaults } from "drizzle-orm/effect-postgres";
import { Context, Effect, Layer } from "effect";
import { AppConfigService } from "#src/config.ts";
import { relations } from "./drizzle/relations.ts";
import { makeTypeRegistry, registerDatabaseTypes } from "./pg-types.ts";

// ---------------------------------------------------------------------------
// DatabaseClient — Drizzle ORM client as an Effect service, backed by drizzle's
// native Effect integration (`drizzle-orm/effect-postgres`) over `@effect/sql-pg`.
//
// Query builders returned by this `db` are themselves `Effect`s (yield them
// directly — see runDbQuery), so there is no Promise bridging. The underlying
// PgClient owns a connection pool built once when the layer is constructed and
// shared across all requests through the ManagedRuntime.
//
// `relations` (see ./drizzle/relations.ts) powers the `db.query.*` relational
// API; it carries no runtime FKs of its own, it only describes the join graph.
//
// Result decoding goes through effect-postgres's codecs into our custom Temporal
// column types (schema/types.ts), whose fromDriver handles both string and Date
// driver values: the binary protocol decodes `timestamp` to a Date carrying
// its wall time in UTC fields, and `date` to text.
// ---------------------------------------------------------------------------

// Connections LISTEN holds for the process lifetime: the WebDAV-Push and iMIP outbox workers
const LISTEN_CONNECTIONS = 2;
const QUERY_CONNECTIONS = 10;
// Distinct statements each connection keeps prepared before evicting the least recently used
const PREPARED_STATEMENTS_PER_CONNECTION = 2048;

// Exported as well as consumed here: the WebDAV-Push listener needs PgClient itself for `listen`, which Drizzle does not surface
export const PgClientLive = Layer.unwrap(
	Effect.gen(function* () {
		const {
			database: { url },
		} = yield* AppConfigService;
		const types = makeTypeRegistry();
		return PgClient.layerFrom(
			PgClient.make({
				url,
				applicationName: "shuriken",
				maxConnections: QUERY_CONNECTIONS + LISTEN_CONNECTIONS,
				preparedStatementCacheSize: PREPARED_STATEMENTS_PER_CONNECTION,
				types,
			}).pipe(
				// The pool connects lazily, so this is also what fails startup on an unreachable database
				Effect.tap((client) => registerDatabaseTypes(client, types)),
			),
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
