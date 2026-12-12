// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { type Placeholder, sql } from "drizzle-orm";
import { Effect } from "effect";
import { DatabaseError } from "#src/domain/errors.ts";
import { DatabaseClient, type DbClient } from "./client.ts";
import { type DrizzleBuilder, QueryTracer } from "./query-tracer.ts";
import { getActiveDb } from "./transaction.ts";

// ---------------------------------------------------------------------------
// runDbQuery — the single entry-point for executing a drizzle query.
//
// - Resolves the active DB client (respecting any open transaction).
// - Executes the builder Effect directly (no Promise bridge), wrapped by the
//   configured QueryTracer, and maps the driver error to DatabaseError.
//
// Usage: return yield* runDbQuery((db) => db.select().from(table).where(...))
// ---------------------------------------------------------------------------

export const runDbQuery = <A>(
	f: (db: DbClient) => DrizzleBuilder<A>,
): Effect.Effect<A, DatabaseError, DatabaseClient> =>
	Effect.gen(function* () {
		const db = yield* DatabaseClient;
		const activeDb = yield* getActiveDb(db);
		const tracer = yield* QueryTracer;
		return yield* tracer
			.query(f(activeDb))
			.pipe(Effect.mapError((e) => new DatabaseError({ cause: e })));
	});

/** A drizzle statement compiled by `.prepare()`; each run only binds its placeholder values */
export interface PreparedStatement<A> {
	readonly execute: (
		values?: Record<string, unknown>,
	) => Effect.Effect<A, unknown, never>;
	readonly getQuery: () => { readonly sql: string };
}

/**
 * Compiles `build` once per database client and runs it with `values` bound
 * to its placeholders, whose names `_names` lists for the types. The driver
 * takes the connection from the fiber, so the one statement also runs inside
 * an open transaction.
 */
export const preparedQuery = <A, const K extends string>(
	_names: ReadonlyArray<K>,
	build: (
		db: DbClient,
		placeholder: (name: K) => Placeholder<K>,
	) => PreparedStatement<A>,
): ((
	values: Readonly<Record<K, unknown>>,
) => Effect.Effect<A, DatabaseError, DatabaseClient>) => {
	const placeholder = (name: K): Placeholder<K> => sql.placeholder(name);
	const compiled = new WeakMap<DbClient, PreparedStatement<A>>();
	const statementFor = (db: DbClient): PreparedStatement<A> => {
		const cached = compiled.get(db);
		if (cached !== undefined) {
			return cached;
		}
		const statement = build(db, placeholder);
		compiled.set(db, statement);
		return statement;
	};
	return (values) =>
		Effect.gen(function* () {
			const statement = statementFor(yield* DatabaseClient);
			const tracer = yield* QueryTracer;
			const run = Object.assign(statement.execute(values), {
				toSQL: () => ({ sql: statement.getQuery().sql, params: [values] }),
			});
			return yield* tracer
				.query(run)
				.pipe(Effect.mapError((e) => new DatabaseError({ cause: e })));
		});
};

// ---------------------------------------------------------------------------
// runDbRaw — the escape hatch for statements drizzle models as raw SQL rather
// than a query builder (`db.execute`), which therefore carry no `.toSQL()` for
// runDbQuery to read. Used for session settings and advisory locks, where
// there is no builder to express the statement.
//
// The span/log label is supplied by the caller in place of the captured SQL.
// ---------------------------------------------------------------------------

export const runDbRaw = <A>(
	label: string,
	f: (db: DbClient) => Effect.Effect<A, unknown, never>,
): Effect.Effect<A, DatabaseError, DatabaseClient> =>
	Effect.gen(function* () {
		const db = yield* DatabaseClient;
		const activeDb = yield* getActiveDb(db);
		const tracer = yield* QueryTracer;
		return yield* tracer
			.raw(label, f(activeDb))
			.pipe(Effect.mapError((e) => new DatabaseError({ cause: e })));
	});
