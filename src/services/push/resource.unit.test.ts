// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Option } from "effect";
import { PUSH_DEPTH_INFINITY } from "#src/db/drizzle/schema/push.ts";
import { CollectionId, PrincipalId } from "#src/domain/ids.ts";
import {
	capabilitiesFor,
	homeOfCollection,
	negotiateDepth,
	type PushResource,
	toResourceRow,
} from "./resource.ts";

const COLLECTION = CollectionId("00000000-0000-7000-8000-000000000001");
const PRINCIPAL = PrincipalId("00000000-0000-7000-8000-000000000002");

const collection = (
	collectionType:
		| "calendar"
		| "addressbook"
		| "inbox"
		| "outbox"
		| "collection",
): PushResource => ({ kind: "collection", id: COLLECTION, collectionType });

describe("capabilitiesFor", () => {
	it("gives calendars and address books both triggers", () => {
		for (const type of ["calendar", "addressbook"] as const) {
			const caps = capabilitiesFor(collection(type));
			expect(caps.contentDepth).toEqual(Option.some(1));
			expect(caps.propertyDepth).toEqual(Option.some(0));
		}
	});

	it("gives scheduling collections content updates only", () => {
		for (const type of ["inbox", "outbox"] as const) {
			const caps = capabilitiesFor(collection(type));
			expect(caps.contentDepth).toEqual(Option.some(1));
			expect(caps.propertyDepth).toEqual(Option.none());
		}
	});

	it("gives a collection home content updates only", () => {
		const caps = capabilitiesFor({
			kind: "home",
			id: PRINCIPAL,
			namespace: "cal",
		});
		expect(caps.contentDepth).toEqual(Option.some(1));
		expect(caps.propertyDepth).toEqual(Option.none());
	});

	it("gives a principal property updates only", () => {
		const caps = capabilitiesFor({ kind: "principal", id: PRINCIPAL });
		expect(caps.contentDepth).toEqual(Option.none());
		expect(caps.propertyDepth).toEqual(Option.some(0));
	});
});

describe("negotiateDepth", () => {
	it("downgrades infinity to the supported maximum (draft example 2)", () => {
		expect(
			negotiateDepth(Option.some(PUSH_DEPTH_INFINITY), Option.some(1)),
		).toEqual(Option.some(1));
	});

	it("drops a trigger the resource does not support (draft example 3)", () => {
		expect(negotiateDepth(Option.some(0), Option.none())).toEqual(
			Option.none(),
		);
	});

	it("keeps a depth at or below the maximum", () => {
		expect(negotiateDepth(Option.some(0), Option.some(1))).toEqual(
			Option.some(0),
		);
		expect(negotiateDepth(Option.some(1), Option.some(1))).toEqual(
			Option.some(1),
		);
	});

	it("registers nothing when the client asked for nothing", () => {
		expect(negotiateDepth(Option.none(), Option.some(1))).toEqual(
			Option.none(),
		);
	});
});

describe("toResourceRow", () => {
	it("addresses each resource kind by a distinct type", () => {
		expect(toResourceRow(collection("calendar"))).toEqual({
			resourceType: "collection",
			resourceId: COLLECTION,
		});
		expect(toResourceRow({ kind: "principal", id: PRINCIPAL })).toEqual({
			resourceType: "principal",
			resourceId: PRINCIPAL,
		});
		expect(
			toResourceRow({ kind: "home", id: PRINCIPAL, namespace: "card" }),
		).toEqual({ resourceType: "home-card", resourceId: PRINCIPAL });
	});

	it("separates the homes a principal owns", () => {
		const types = (["cal", "card", "inbox", "outbox", "col"] as const).map(
			(namespace) =>
				toResourceRow({ kind: "home", id: PRINCIPAL, namespace }).resourceType,
		);
		expect(new Set(types).size).toBe(types.length);
	});
});

describe("homeOfCollection", () => {
	it("routes each collection type to the home it is listed in", () => {
		expect(toResourceRow(homeOfCollection(PRINCIPAL, "calendar"))).toEqual({
			resourceType: "home-cal",
			resourceId: PRINCIPAL,
		});
		expect(toResourceRow(homeOfCollection(PRINCIPAL, "addressbook"))).toEqual({
			resourceType: "home-card",
			resourceId: PRINCIPAL,
		});
	});
});
