// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import pg from "pg";
import { pgTypeParsers } from "./client.ts";

const parse = (oid: number, text: string): unknown =>
	pgTypeParsers.getTypeParser(oid, "text")(text);

describe("pgTypeParsers", () => {
	it("keeps a TIMESTAMP's wall time as text, even one in a DST gap", () => {
		expect(parse(pg.types.builtins.TIMESTAMP, "2030-03-10 02:30:00")).toBe(
			"2030-03-10 02:30:00",
		);
	});

	it("keeps a DATE as text", () => {
		expect(parse(pg.types.builtins.DATE, "2030-03-17")).toBe("2030-03-17");
	});

	it("leaves every other type to node-postgres", () => {
		expect(parse(pg.types.builtins.INT4, "42")).toBe(42);
		expect(parse(pg.types.builtins.BOOL, "t")).toBe(true);
	});
});
