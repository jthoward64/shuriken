// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Option } from "effect";
import { parseHttpDate, toHttpDate } from "./http-date.ts";

// The example from RFC 9110 section 5.6.7
const RFC_EXAMPLE = "Sun, 06 Nov 1994 08:49:37 GMT";
const RFC_INSTANT = Temporal.Instant.from("1994-11-06T08:49:37Z");

describe("toHttpDate", () => {
	it("formats the RFC 9110 example", () => {
		expect(toHttpDate(RFC_INSTANT)).toBe(RFC_EXAMPLE);
	});

	it("zero-pads every fixed-width field", () => {
		expect(toHttpDate(Temporal.Instant.from("2026-01-02T03:04:05Z"))).toBe(
			"Fri, 02 Jan 2026 03:04:05 GMT",
		);
	});

	it("truncates sub-second precision before the epoch", () => {
		expect(toHttpDate(Temporal.Instant.from("1969-12-31T23:59:59.5Z"))).toBe(
			"Wed, 31 Dec 1969 23:59:59 GMT",
		);
	});

	it("names the weekday Temporal does across a span of days", () => {
		const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
		const start = Temporal.Instant.from("1965-03-01T12:00:00Z");
		for (let day = 0; day < 40_000; day += 37) {
			const instant = start.add({ hours: day * 24 });
			const expected = names[instant.toZonedDateTimeISO("UTC").dayOfWeek - 1];
			expect(toHttpDate(instant).slice(0, 3)).toBe(expected);
		}
	});
});

describe("parseHttpDate", () => {
	it("round-trips the RFC 9110 example", () => {
		expect(Option.getOrNull(parseHttpDate(RFC_EXAMPLE))?.toString()).toBe(
			RFC_INSTANT.toString(),
		);
	});

	it("reads the expiry from the draft's own registration example", () => {
		const parsed = parseHttpDate("Wed, 20 Dec 2023 10:03:31 GMT");
		expect(Option.getOrNull(parsed)?.toString()).toBe(
			Temporal.Instant.from("2023-12-20T10:03:31Z").toString(),
		);
	});

	it("ignores a weekday that disagrees with the date", () => {
		// RFC 9110 tells recipients not to reject on this
		expect(Option.isSome(parseHttpDate("Mon, 06 Nov 1994 08:49:37 GMT"))).toBe(
			true,
		);
	});

	it("rejects anything that is not IMF-fixdate", () => {
		for (const bad of [
			"Sunday, 06-Nov-94 08:49:37 GMT",
			"Sun Nov  6 08:49:37 1994",
			"1994-11-06T08:49:37Z",
			"Sun, 06 Nov 1994 08:49:37 UTC",
			"Sun, 06 Xxx 1994 08:49:37 GMT",
			"",
		]) {
			expect(parseHttpDate(bad)).toEqual(Option.none());
		}
	});
});
