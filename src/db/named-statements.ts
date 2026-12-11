// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type pg from "pg";

// Distinct statement texts that get a name; texts beyond it (mostly IN lists of
// a new length) run unnamed, so neither this map nor any connection's set of
// prepared statements grows without bound
const MAX_NAMED_STATEMENTS = 2048;

// Adds a stable `name` to a parameterised query so node-postgres prepares it
// once per connection and Postgres can reuse its plan. Cursors and queries
// that already carry a name pass through untouched.
const withName = (
	names: Map<string, string>,
	config: unknown,
	values: unknown,
): unknown => {
	const text =
		typeof config === "string"
			? config
			: typeof config === "object" &&
					config !== null &&
					!("submit" in config) &&
					!("name" in config) &&
					"text" in config &&
					typeof config.text === "string"
				? config.text
				: undefined;
	const params =
		typeof config === "object" && config !== null && "values" in config
			? config.values
			: values;
	if (text === undefined || !Array.isArray(params) || params.length === 0) {
		return config;
	}
	let name = names.get(text);
	if (name === undefined) {
		if (names.size >= MAX_NAMED_STATEMENTS) {
			return config;
		}
		name = `shuriken_${names.size}`;
		names.set(text, name);
	}
	return typeof config === "string"
		? { text, name }
		: { ...(config as object), name };
};

/** Names every parameterised statement run on the pool's connections */
export const nameStatements = (pool: pg.Pool): void => {
	const names = new Map<string, string>();
	pool.on("connect", (client: pg.PoolClient) => {
		const query: unknown = Reflect.get(client, "query");
		Reflect.set(
			client,
			"query",
			(config: unknown, values: unknown, callback: unknown) =>
				Reflect.apply(query as (...args: Array<unknown>) => unknown, client, [
					withName(names, config, values),
					values,
					callback,
				]),
		);
	});
};
