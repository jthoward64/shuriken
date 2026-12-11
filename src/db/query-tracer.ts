// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Context, Effect, Layer } from "effect";
import { AppConfigService } from "#src/config.ts";

const WHITESPACE = /\s+/u;

/** Every drizzle effect query builder: yield it to execute, `.toSQL()` to read its statement */
export interface DrizzleBuilder<A> extends Effect.Effect<A, unknown, never> {
	toSQL: () => { sql: string; params: Array<unknown> };
}

/** How runDbQuery / runDbRaw wrap the statements they execute */
export interface QueryTracer {
	readonly query: <A>(
		builder: DrizzleBuilder<A>,
	) => Effect.Effect<A, unknown, never>;
	readonly raw: <A>(
		label: string,
		effect: Effect.Effect<A, unknown, never>,
	) => Effect.Effect<A, unknown, never>;
}

const untraced: QueryTracer = {
	query: (builder) => builder,
	raw: (_label, effect) => effect,
};

// `.toSQL()` compiles the statement a second time, on top of the compile that executing it does
const traced: QueryTracer = {
	query: (builder) => {
		const { sql, params } = builder.toSQL();
		const op = sql.trim().split(WHITESPACE)[0]?.toLowerCase() ?? "query";
		return Effect.logDebug("db.query", { sql, params }).pipe(
			Effect.andThen(builder),
			Effect.withSpan(`db.${op}`, {
				attributes: { "db.statement": sql, "db.system": "postgresql" },
			}),
		);
	},
	raw: (label, effect) =>
		Effect.logDebug("db.raw", { label }).pipe(
			Effect.andThen(effect),
			Effect.withSpan(`db.raw.${label}`, {
				attributes: { "db.system": "postgresql" },
			}),
		),
};

export const QueryTracer = Context.Reference<QueryTracer>("QueryTracer", {
	defaultValue: () => untraced,
});

export const QueryTracerLive = Layer.effect(
	QueryTracer,
	Effect.gen(function* () {
		const { database } = yield* AppConfigService;
		return database.queryTracing ? traced : untraced;
	}),
);
