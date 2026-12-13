// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Context, Effect, Layer } from "effect";
import { AppConfigService } from "#src/config.ts";

/** Whether `traced` functions open a span and record a stack frame on each call */
export const SpanTracing = Context.Reference<boolean>("SpanTracing", {
	defaultValue: () => false,
});

export const SpanTracingLive = Layer.effect(
	SpanTracing,
	Effect.gen(function* () {
		const { tracing } = yield* AppConfigService;
		return tracing.spans;
	}),
);

/**
 * `Effect.fn(name)` while SpanTracing is on, `Effect.fnUntraced` otherwise.
 * Both are built once at definition; each call picks one.
 */
export const traced = (name: string): Effect.fn.Untraced =>
	// Effect.fn's overloads only admit an untyped implementation
	((...definition: ReadonlyArray<unknown>) => {
		const withSpan: (
			this: unknown,
			...args: ReadonlyArray<unknown>
		) => Effect.Effect<unknown, unknown, unknown> = Reflect.apply(
			Effect.fn(name),
			undefined,
			definition,
		);
		const withoutSpan: typeof withSpan = Reflect.apply(
			Effect.fnUntraced,
			undefined,
			definition,
		);
		return function (this: unknown, ...args: ReadonlyArray<unknown>) {
			return SpanTracing.pipe(
				Effect.flatMap((on) =>
					Reflect.apply(on ? withSpan : withoutSpan, this, args),
				),
			);
		};
	}) as unknown as Effect.fn.Untraced;
