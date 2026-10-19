// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Option } from "effect";
import { PushSubscriptionId, type UuidString } from "#src/domain/ids.ts";
import { mergeOutbox } from "./drain.ts";
import type { PushOutboxRow } from "./repository.ts";

const CALENDAR: UuidString = "00000000-0000-7000-8000-00000000000a";
const OTHER: UuidString = "00000000-0000-7000-8000-00000000000b";
const SUB_A = PushSubscriptionId("00000000-0000-7000-8000-000000000001");
const SUB_B = PushSubscriptionId("00000000-0000-7000-8000-000000000002");

let sequence = 0;
const row = (
	overrides: Partial<PushOutboxRow> & Pick<PushOutboxRow, "kind">,
): PushOutboxRow => ({
	id: `00000000-0000-7000-8000-${String(sequence++).padStart(12, "0")}`,
	resourceType: "collection",
	resourceId: CALENDAR,
	syncToken: null,
	suppressRegistrationIds: null,
	...overrides,
});

describe("mergeOutbox", () => {
	it("collapses a burst of content updates into one message", () => {
		// Section 4.3: all but the last of a run of content updates may be
		// omitted, because the newest sync token subsumes the earlier ones
		const rows = Array.from({ length: 500 }, (_, i) =>
			row({ kind: "content", syncToken: i + 1 }),
		);
		const merged = mergeOutbox(rows);
		expect(merged).toHaveLength(1);
		expect(merged[0]?.contentUpdate).toBe(true);
		expect(merged[0]?.syncToken).toEqual(Option.some(500));
		expect(merged[0]?.propertyUpdate).toBe(false);
	});

	it("never loses a property update inside a run of content updates", () => {
		// Omitting it would leave the client with no idea its properties moved
		const merged = mergeOutbox([
			row({ kind: "content", syncToken: 1 }),
			row({ kind: "property" }),
			row({ kind: "content", syncToken: 2 }),
		]);
		expect(merged).toHaveLength(1);
		expect(merged[0]?.contentUpdate).toBe(true);
		expect(merged[0]?.propertyUpdate).toBe(true);
		expect(merged[0]?.syncToken).toEqual(Option.some(2));
	});

	it("keeps the highest sync token regardless of row order", () => {
		const merged = mergeOutbox([
			row({ kind: "content", syncToken: 9 }),
			row({ kind: "content", syncToken: 4 }),
		]);
		expect(merged[0]?.syncToken).toEqual(Option.some(9));
	});

	it("carries no sync token when no content row had one", () => {
		const merged = mergeOutbox([
			row({ kind: "content", resourceType: "home-cal" }),
		]);
		expect(merged[0]?.syncToken).toEqual(Option.none());
	});

	it("merges per resource, not across resources", () => {
		const merged = mergeOutbox([
			row({ kind: "content", syncToken: 1 }),
			row({ kind: "content", resourceId: OTHER, syncToken: 2 }),
		]);
		expect(merged).toHaveLength(2);
	});

	it("suppresses a registration only when every change named it", () => {
		// One change it did not suppress is still news it has not heard
		const merged = mergeOutbox([
			row({ kind: "content", syncToken: 1, suppressRegistrationIds: [SUB_A] }),
			row({ kind: "content", syncToken: 2, suppressRegistrationIds: [SUB_A] }),
		]);
		expect([...(merged[0]?.suppressed ?? [])]).toEqual([SUB_A]);

		const partial = mergeOutbox([
			row({ kind: "content", syncToken: 1, suppressRegistrationIds: [SUB_A] }),
			row({ kind: "content", syncToken: 2 }),
		]);
		expect([...(partial[0]?.suppressed ?? [])]).toEqual([]);
	});

	it("keeps only the registrations common to every change", () => {
		const merged = mergeOutbox([
			row({
				kind: "content",
				syncToken: 1,
				suppressRegistrationIds: [SUB_A, SUB_B],
			}),
			row({ kind: "content", syncToken: 2, suppressRegistrationIds: [SUB_B] }),
		]);
		expect([...(merged[0]?.suppressed ?? [])]).toEqual([SUB_B]);
	});

	it("returns nothing for an empty claim", () => {
		expect(mergeOutbox([])).toEqual([]);
	});
});
