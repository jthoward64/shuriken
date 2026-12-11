// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Layer } from "effect";
import { AppConfigService } from "#src/config.ts";
import { testAppConfig } from "#src/testing/config.ts";
import {
	type DrizzleBuilder,
	QueryTracer,
	QueryTracerLive,
} from "./query-tracer.ts";

const fakeBuilder = (): {
	builder: DrizzleBuilder<number>;
	compiles: () => number;
} => {
	let compiles = 0;
	const builder = Object.assign(Effect.succeed(42), {
		toSQL: () => {
			compiles += 1;
			return { sql: "select 42", params: [] };
		},
	});
	return { builder, compiles: () => compiles };
};

const runQuery = <ROut>(
	builder: DrizzleBuilder<number>,
	layer: Layer.Layer<ROut>,
): Promise<number> =>
	Effect.provide(
		QueryTracer.pipe(Effect.flatMap((tracer) => tracer.query(builder))),
		layer,
	).pipe(Effect.runPromise);

const tracerLayer = (queryTracing: boolean) =>
	QueryTracerLive.pipe(
		Layer.provide(
			Layer.succeed(AppConfigService, {
				...testAppConfig,
				database: { ...testAppConfig.database, queryTracing },
			}),
		),
	);

describe("QueryTracer", () => {
	it("leaves the statement uncompiled by default", async () => {
		const { builder, compiles } = fakeBuilder();
		expect(await runQuery(builder, Layer.empty)).toBe(42);
		expect(compiles()).toBe(0);
	});

	it("leaves the statement uncompiled when tracing is off", async () => {
		const { builder, compiles } = fakeBuilder();
		const result = await runQuery(builder, tracerLayer(false));
		expect(result).toBe(42);
		expect(compiles()).toBe(0);
	});

	it("reads the statement once when tracing is on", async () => {
		const { builder, compiles } = fakeBuilder();
		const result = await runQuery(builder, tracerLayer(true));
		expect(result).toBe(42);
		expect(compiles()).toBe(1);
	});
});
