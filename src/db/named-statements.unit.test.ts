// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import pg from "pg";
import { nameStatements } from "./named-statements.ts";

// A client whose query records the config it was handed
const connectRecordingClient = (): {
	readonly query: (...args: Array<unknown>) => unknown;
	readonly seen: Array<unknown>;
} => {
	const pool = new pg.Pool();
	nameStatements(pool);
	const seen: Array<unknown> = [];
	const client = {
		query: (config: unknown) => {
			seen.push(config);
		},
	};
	pool.emit("connect", client);
	return {
		query: (...args) => Reflect.apply(client.query, client, args),
		seen,
	};
};

describe("nameStatements", () => {
	it("names a parameterised text query and reuses the name for the same text", () => {
		const { query, seen } = connectRecordingClient();
		query("select $1", [1]);
		query("select $1 + 1", [1]);
		query("select $1", [2]);
		expect(seen).toEqual([
			{ text: "select $1", name: "shuriken_0" },
			{ text: "select $1 + 1", name: "shuriken_1" },
			{ text: "select $1", name: "shuriken_0" },
		]);
	});

	it("names a parameterised config object and keeps its other fields", () => {
		const { query, seen } = connectRecordingClient();
		query({ text: "select $1", values: [1], rowMode: "array" });
		expect(seen).toEqual([
			{ text: "select $1", values: [1], rowMode: "array", name: "shuriken_0" },
		]);
	});

	it("leaves unparameterised queries, cursors and named queries alone", () => {
		const { query, seen } = connectRecordingClient();
		const cursor = { submit: () => undefined, text: "select $1", values: [1] };
		const named = { text: "select $1", values: [1], name: "mine" };
		query("BEGIN");
		query("select 1", []);
		query(cursor);
		query(named);
		expect(seen).toEqual(["BEGIN", "select 1", cursor, named]);
	});
});
