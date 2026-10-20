// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Option } from "effect";
import { Temporal } from "temporal-polyfill";
import { isNewerReply } from "./reply-order.ts";
import type { ReplyStamp } from "./types.ts";

const stamp = (sequence: number, dtstamp?: string): ReplyStamp => ({
	sequence,
	dtstamp: Option.map(Option.fromNullishOr(dtstamp), (s) =>
		Temporal.Instant.from(s),
	),
});

const EARLY = "2030-01-01T09:00:00Z";
const LATE = "2030-01-01T10:00:00Z";

describe("isNewerReply (RFC 5546 §2.1.5)", () => {
	it("accepts the first reply", () => {
		expect(isNewerReply(Option.none(), stamp(0, EARLY))).toBe(true);
	});

	it("orders by SEQUENCE first", () => {
		expect(isNewerReply(Option.some(stamp(1, LATE)), stamp(2, EARLY))).toBe(
			true,
		);
		expect(isNewerReply(Option.some(stamp(2, EARLY)), stamp(1, LATE))).toBe(
			false,
		);
	});

	it("breaks a SEQUENCE tie on the later DTSTAMP", () => {
		expect(isNewerReply(Option.some(stamp(0, EARLY)), stamp(0, LATE))).toBe(
			true,
		);
		expect(isNewerReply(Option.some(stamp(0, LATE)), stamp(0, EARLY))).toBe(
			false,
		);
	});

	it("drops a duplicate of the reply already applied", () => {
		expect(isNewerReply(Option.some(stamp(0, LATE)), stamp(0, LATE))).toBe(
			false,
		);
	});

	it("sorts a missing DTSTAMP earliest", () => {
		expect(isNewerReply(Option.some(stamp(0, EARLY)), stamp(0))).toBe(false);
		expect(isNewerReply(Option.some(stamp(0)), stamp(0, EARLY))).toBe(true);
	});

	it("lets the later arrival win when neither carries a DTSTAMP", () => {
		expect(isNewerReply(Option.some(stamp(0)), stamp(0))).toBe(true);
	});
});
