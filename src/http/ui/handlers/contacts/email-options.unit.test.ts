// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { emailOptions } from "./email-options.ts";

const card = (fn: string | null, emails: ReadonlyArray<string>) => ({
	instanceId: "i",
	entityId: "e",
	collectionId: "c",
	fn,
	emails,
	phones: [],
});

describe("emailOptions", () => {
	const cards = [
		card("Alice Smith", ["alice@example.com", "a.smith@work.example"]),
		card(null, ["bob@example.org"]),
		card("Alice Again", ["ALICE@example.com"]),
	];

	it("matches on name or address and offers each address once", () => {
		expect(emailOptions(cards, "alice")).toEqual([
			{
				value: "alice@example.com",
				label: "Alice Smith",
				description: "alice@example.com",
			},
			{
				value: "a.smith@work.example",
				label: "Alice Smith",
				description: "a.smith@work.example",
			},
		]);
	});

	it("labels a nameless contact by its address", () => {
		expect(emailOptions(cards, "bob@")).toEqual([
			{ value: "bob@example.org", label: "bob@example.org" },
		]);
	});

	it("offers nothing for a blank query", () => {
		expect(emailOptions(cards, " ")).toEqual([]);
	});
});
