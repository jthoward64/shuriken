// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Option } from "effect";
import {
	type PushSuppression,
	parsePushDontNotify,
} from "./push-dont-notify.ts";

const ID = "018f3a2b-0000-7000-8000-00000000000a";
const URL_FOR = (id: string) =>
	`https://example.com/dav/push-subscriptions/${id}`;

const parse = (value: string | undefined): PushSuppression | undefined =>
	Option.getOrUndefined(
		parsePushDontNotify(
			new Headers(value === undefined ? {} : { "Push-Dont-Notify": value }),
		),
	);

describe("parsePushDontNotify", () => {
	it("is absent when the header is not sent", () => {
		expect(parse(undefined)).toBeUndefined();
	});

	it("reads the asterisk form", () => {
		expect(parse("*")).toEqual({ kind: "all" });
		expect(parse("  *  ")).toEqual({ kind: "all" });
	});

	it("reads one quoted registration URL", () => {
		expect(parse(`"${URL_FOR(ID)}"`)).toEqual({ kind: "some", ids: [ID] });
	});

	it("reads a list of values", () => {
		const other = "018f3a2b-0000-7000-8000-00000000000b";
		expect(parse(`"${URL_FOR(ID)}", "${URL_FOR(other)}"`)).toEqual({
			kind: "some",
			ids: [ID, other],
		});
	});

	it("ignores invalid values rather than failing the request", () => {
		// Section 4.2: "A server MUST ignore invalid values"
		for (const bad of [
			URL_FOR(ID), // unquoted
			'"https://example.com/dav/principals/alice/"', // not a registration URL
			'"https://example.com/dav/push-subscriptions/not-a-uuid"',
			'"not a url"',
			'""',
			"",
		]) {
			expect(parse(bad), bad).toBeUndefined();
		}
	});

	it("keeps the valid values out of a mixed list", () => {
		expect(parse(`"nonsense", "${URL_FOR(ID)}"`)).toEqual({
			kind: "some",
			ids: [ID],
		});
	});

	it("accepts a registration URL from another origin behind a proxy", () => {
		// Only the path shape identifies the registration; the client echoes
		// whatever origin the Location header gave it
		expect(
			parse(`"https://dav.internal:8443/dav/push-subscriptions/${ID}"`),
		).toEqual({ kind: "some", ids: [ID] });
	});
});
