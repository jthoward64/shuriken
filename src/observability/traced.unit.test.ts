// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Option } from "effect";
import { SpanTracing, traced } from "./traced.ts";

const probe = traced("probe")(
	function* (n: number) {
		const span = yield* Effect.option(Effect.currentSpan);
		return { n, span: Option.map(span, (s) => s.name) };
	},
	Effect.map((result) => ({ ...result, piped: true })),
);

describe("traced", () => {
	it("runs without a span by default", async () => {
		expect(await Effect.runPromise(probe(1))).toEqual({
			n: 1,
			span: Option.none(),
			piped: true,
		});
	});

	it("opens a span named after the function while SpanTracing is on", async () => {
		const result = await Effect.runPromise(
			probe(2).pipe(Effect.provideService(SpanTracing, true)),
		);
		expect(result).toEqual({ n: 2, span: Option.some("probe"), piped: true });
	});
});
