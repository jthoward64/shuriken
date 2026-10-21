// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Option } from "effect";
import {
	originatorsAuthenticated,
	parseAuthenticationResults,
} from "./authentication-results.ts";

const TRUSTED = ["mx.example.net"];
const FULL =
	"mx.example.net; spf=pass smtp.mailfrom=carol@external.test; dkim=pass header.d=external.test; dmarc=pass (p=reject dis=none) header.from=external.test";

describe("parseAuthenticationResults (RFC 8601 §2.2)", () => {
	it("reads the authserv-id and every method with its properties", () => {
		const parsed = Option.getOrThrow(parseAuthenticationResults(FULL));
		expect(parsed.authservId).toBe("mx.example.net");
		expect(parsed.results.map((r) => [r.method, r.result])).toEqual([
			["spf", "pass"],
			["dkim", "pass"],
			["dmarc", "pass"],
		]);
		expect(parsed.results[2]?.properties.get("header.from")).toBe(
			"external.test",
		);
	});

	it("ignores a semicolon inside a comment", () => {
		const parsed = Option.getOrThrow(
			parseAuthenticationResults(
				"mx.example.net (Postfix; v1); dmarc=pass header.from=external.test",
			),
		);
		expect(parsed.authservId).toBe("mx.example.net");
		expect(parsed.results.map((r) => r.method)).toEqual(["dmarc"]);
	});

	it("skips a version after the authserv-id and a method version", () => {
		const parsed = Option.getOrThrow(
			parseAuthenticationResults(
				"mx.example.net 1; dkim/1=pass header.d=external.test",
			),
		);
		expect(parsed.authservId).toBe("mx.example.net");
		expect(parsed.results[0]?.method).toBe("dkim");
	});

	it("unquotes a quoted property value", () => {
		const parsed = Option.getOrThrow(
			parseAuthenticationResults(
				'mx.example.net; dmarc=pass header.from="external.test"',
			),
		);
		expect(parsed.results[0]?.properties.get("header.from")).toBe(
			"external.test",
		);
	});

	it("reads `none` as no results", () => {
		const parsed = Option.getOrThrow(
			parseAuthenticationResults("mx.example.net; none"),
		);
		expect(parsed.results).toEqual([]);
	});

	it("is absent for an empty value", () => {
		expect(Option.isNone(parseAuthenticationResults("  "))).toBe(true);
	});
});

describe("originatorsAuthenticated", () => {
	it("checks nothing when no authserv-id is trusted (RFC 8601 §7.1)", () => {
		expect(
			originatorsAuthenticated([], [], ["mailto:carol@external.test"]),
		).toBe(true);
	});

	it("accepts a trusted dmarc=pass for the originator's domain", () => {
		expect(
			originatorsAuthenticated(TRUSTED, [FULL], ["mailto:carol@external.test"]),
		).toBe(true);
	});

	it("compares methods, results and domains case-insensitively", () => {
		expect(
			originatorsAuthenticated(
				TRUSTED,
				["MX.Example.NET; DMARC=Pass header.From=External.TEST"],
				["mailto:Carol@external.test"],
			),
		).toBe(true);
	});

	it("ignores results from an authserv-id that is not trusted", () => {
		expect(
			originatorsAuthenticated(
				TRUSTED,
				["mx.attacker.test; dmarc=pass header.from=external.test"],
				["mailto:carol@external.test"],
			),
		).toBe(false);
	});

	it("refuses a DMARC failure", () => {
		expect(
			originatorsAuthenticated(
				TRUSTED,
				["mx.example.net; dmarc=fail header.from=external.test"],
				["mailto:carol@external.test"],
			),
		).toBe(false);
	});

	it("refuses a pass for a different domain", () => {
		expect(
			originatorsAuthenticated(
				TRUSTED,
				["mx.example.net; dmarc=pass header.from=mail.external.test"],
				["mailto:carol@external.test"],
			),
		).toBe(false);
	});

	it("needs every originator's domain covered", () => {
		expect(
			originatorsAuthenticated(
				TRUSTED,
				[FULL],
				["mailto:carol@external.test", "mailto:dave@other.test"],
			),
		).toBe(false);
		expect(
			originatorsAuthenticated(
				TRUSTED,
				[FULL],
				["mailto:carol@external.test", "mailto:erin@external.test"],
			),
		).toBe(true);
	});

	it("refuses a message with no originator when checking", () => {
		expect(originatorsAuthenticated(TRUSTED, [FULL], [])).toBe(false);
	});

	it("refuses a message with no Authentication-Results when checking", () => {
		expect(
			originatorsAuthenticated(TRUSTED, [], ["mailto:carol@external.test"]),
		).toBe(false);
	});
});
