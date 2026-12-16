// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { suppressesReply } from "./schedule-reply.ts";

const headers = (value?: string) =>
	new Headers(value === undefined ? {} : { "Schedule-Reply": value });

describe("suppressesReply", () => {
	it("suppresses only for F, in any case", () => {
		expect(suppressesReply(headers("F"))).toBe(true);
		expect(suppressesReply(headers(" f "))).toBe(true);
	});

	it("sends for T, an absent header and anything unrecognised", () => {
		expect(suppressesReply(headers("T"))).toBe(false);
		expect(suppressesReply(headers())).toBe(false);
		expect(suppressesReply(headers("no"))).toBe(false);
	});
});
