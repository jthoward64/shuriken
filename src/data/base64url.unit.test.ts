// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Option } from "effect";
import { fromBase64Url, randomBase64Url, toBase64Url } from "./base64url.ts";

const bytes = (...values: ReadonlyArray<number>): Uint8Array =>
	Uint8Array.from(values);

const decoded = (value: string): Uint8Array | undefined =>
	Option.getOrUndefined(fromBase64Url(value));

describe("toBase64Url", () => {
	it("uses the URL-safe alphabet and strips padding", () => {
		// 0xFB 0xFF encodes to "+/8=" in standard base64
		expect(toBase64Url(bytes(0xfb, 0xff))).toBe("-_8");
	});

	it("encodes the empty input as the empty string", () => {
		expect(toBase64Url(new Uint8Array(0))).toBe("");
	});

	it("handles every byte value", () => {
		const all = Uint8Array.from({ length: 256 }, (_, i) => i);
		expect(decoded(toBase64Url(all))).toEqual(all);
	});
});

describe("fromBase64Url", () => {
	it("round-trips each unpadded length", () => {
		for (const input of [bytes(1), bytes(1, 2), bytes(1, 2, 3)]) {
			expect(decoded(toBase64Url(input))).toEqual(input);
		}
	});

	it("accepts input that still carries padding", () => {
		expect(decoded("-_8=")).toEqual(bytes(0xfb, 0xff));
	});

	it("decodes the RFC 8291 section 5 auth secret", () => {
		expect(decoded("BTBZMqHH6r4Tts7J_aSIgg")).toHaveLength(16);
	});

	it("rejects the standard-base64 alphabet", () => {
		expect(fromBase64Url("+/8")).toEqual(Option.none());
	});

	it("rejects a lone trailing character", () => {
		expect(fromBase64Url("AAAAA")).toEqual(Option.none());
	});

	it("rejects non-alphabet characters", () => {
		expect(fromBase64Url("abc$")).toEqual(Option.none());
		expect(fromBase64Url("héllo")).toEqual(Option.none());
	});
});

describe("randomBase64Url", () => {
	it("produces the base64url length for the byte count", () => {
		// 24 bytes → 32 chars with no padding, the share-link token shape
		expect(randomBase64Url(24)).toHaveLength(32);
	});

	it("does not repeat", () => {
		expect(randomBase64Url(16)).not.toBe(randomBase64Url(16));
	});
});
