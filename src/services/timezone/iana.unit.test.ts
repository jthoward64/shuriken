// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, ManagedRuntime, Option } from "effect";
import { IanaTimezoneService, IanaTimezoneServiceLive } from "./iana.ts";

describe("IanaTimezoneService", () => {
	const runtime = ManagedRuntime.make(IanaTimezoneServiceLive);
	const runWith = <A>(eff: Effect.Effect<A, never, IanaTimezoneService>): A =>
		runtime.runSync(eff);

	describe("isKnownTzid", () => {
		it("returns true for a well-known IANA timezone", () => {
			const result = runWith(
				Effect.gen(function* () {
					const svc = yield* IanaTimezoneService;
					return svc.isKnownTzid("America/New_York");
				}),
			);
			expect(result).toBe(true);
		});

		it("returns true for UTC", () => {
			const result = runWith(
				Effect.gen(function* () {
					const svc = yield* IanaTimezoneService;
					return svc.isKnownTzid("UTC");
				}),
			);
			expect(result).toBe(true);
		});

		it("returns false for an unknown timezone", () => {
			const result = runWith(
				Effect.gen(function* () {
					const svc = yield* IanaTimezoneService;
					return svc.isKnownTzid("Invalid/Zone");
				}),
			);
			expect(result).toBe(false);
		});
	});

	describe("listTzids", () => {
		it("returns a non-empty array of timezone IDs", () => {
			const result = runWith(
				Effect.gen(function* () {
					const svc = yield* IanaTimezoneService;
					return svc.listTzids();
				}),
			);
			expect(result.length).toBeGreaterThan(500);
			expect(result).toContain("America/New_York");
			expect(result).toContain("Europe/London");
			expect(result).toContain("UTC");
		});
	});

	describe("getVtimezone", () => {
		it("returns Some with VTIMEZONE block for a known IANA timezone", () => {
			const result = runWith(
				Effect.gen(function* () {
					const svc = yield* IanaTimezoneService;
					return svc.getVtimezone("America/New_York");
				}),
			);
			expect(Option.isSome(result)).toBe(true);
			const block = Option.getOrThrow(result);
			expect(block).toContain("BEGIN:VTIMEZONE");
			expect(block).toContain("TZID:America/New_York");
			expect(block).toContain("END:VTIMEZONE");
		});

		it("returns None for an unknown timezone", () => {
			const result = runWith(
				Effect.gen(function* () {
					const svc = yield* IanaTimezoneService;
					return svc.getVtimezone("Invalid/Zone");
				}),
			);
			expect(Option.isNone(result)).toBe(true);
		});
	});
});
