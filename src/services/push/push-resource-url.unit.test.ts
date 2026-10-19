// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Option } from "effect";
import { parsePushResourceUrl } from "./push-resource-url.ts";

const parsed = (raw: string): string | undefined =>
	Option.getOrUndefined(parsePushResourceUrl(raw));

describe("parsePushResourceUrl", () => {
	it("accepts a real push endpoint unchanged", () => {
		expect(parsed("https://up.example.net/yohd4yai5Phiz1wi")).toBe(
			"https://up.example.net/yohd4yai5Phiz1wi",
		);
	});

	it("folds the spellings that would otherwise register twice", () => {
		const canonical = "https://up.example.net/yohd4yai5Phiz1wi";
		expect(parsed("HTTPS://up.example.net/yohd4yai5Phiz1wi")).toBe(canonical);
		expect(parsed("https://Up.Example.NET/yohd4yai5Phiz1wi")).toBe(canonical);
		expect(parsed("https://up.example.net:443/yohd4yai5Phiz1wi")).toBe(
			canonical,
		);
	});

	it("keeps a non-default port, which addresses a different endpoint", () => {
		expect(parsed("https://up.example.net:8443/abc")).toBe(
			"https://up.example.net:8443/abc",
		);
	});

	it("leaves the path and query byte-exact", () => {
		// The path is an opaque bearer token: re-casing or re-encoding it would
		// deliver the notification somewhere else, or nowhere
		expect(parsed("https://fcm.googleapis.com/fcm/send/AbC%2FdEf-_9")).toBe(
			"https://fcm.googleapis.com/fcm/send/AbC%2FdEf-_9",
		);
		expect(parsed("https://up.example.net/p?Token=AbC&x=Y")).toBe(
			"https://up.example.net/p?Token=AbC&x=Y",
		);
	});

	it("rejects anything that is not https", () => {
		expect(parsePushResourceUrl("http://up.example.net/a")).toEqual(
			Option.none(),
		);
		expect(parsePushResourceUrl("ws://up.example.net/a")).toEqual(
			Option.none(),
		);
		expect(parsePushResourceUrl("/relative/path")).toEqual(Option.none());
		expect(parsePushResourceUrl("not a url")).toEqual(Option.none());
	});

	it("rejects embedded credentials and fragments", () => {
		expect(parsePushResourceUrl("https://user:pw@up.example.net/a")).toEqual(
			Option.none(),
		);
		expect(parsePushResourceUrl("https://up.example.net/a#frag")).toEqual(
			Option.none(),
		);
	});

	it("rejects a URL too long to store", () => {
		const long = `https://up.example.net/${"a".repeat(2048)}`;
		expect(parsePushResourceUrl(long)).toEqual(Option.none());
	});
});
