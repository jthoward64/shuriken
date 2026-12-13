// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer, Logger, ManagedRuntime } from "effect";
import { AppConfigLive, AppConfigService, LogLevelLive } from "#src/config.ts";
import { metricsHandler } from "#src/http/metrics/handler.ts";
import { handleRequest } from "#src/http/router.ts";
import { AppLayer } from "#src/layers.ts";
import { HttpListener } from "#src/platform/http-listener.ts";
import {
	autoLoginStartup,
	basicAuthStartup,
	oidcStartup,
} from "#src/startup.ts";
import { HTTP_INTERNAL_SERVER_ERROR } from "./http/status.ts";

/** Last-resort response for a defect, after logging it outside the failed fiber. */
const defectResponse = (
	runtime: { readonly runPromise: (e: Effect.Effect<void>) => Promise<void> },
	message: string,
	error: unknown,
): Response => {
	void runtime.runPromise(Effect.logError(message, error));
	return new Response("Internal Server Error", {
		status: HTTP_INTERNAL_SERVER_ERROR,
	});
};

/** The whole server: startup tasks, then the HTTP and metrics listeners; launched, it runs until interrupted */
export const ServerLayer = Layer.effectDiscard(
	Effect.gen(function* () {
		const {
			server: { port, host },
			metrics,
		} = yield* AppConfigService;
		const listener = yield* HttpListener;

		// Released after the listeners, which close first, so no request outlives the services
		const runtime = ManagedRuntime.make(AppLayer);
		yield* Effect.addFinalizer(() => Effect.promise(() => runtime.dispose()));

		yield* Effect.promise(() =>
			runtime.runPromise(
				autoLoginStartup.pipe(
					Effect.andThen(basicAuthStartup),
					Effect.andThen(oidcStartup),
					Effect.tapError((err) => Effect.logError("startup failed", err)),
				),
			),
		);

		yield* listener.serve({
			hostname: host,
			port,
			handler: (req, clientAddress) =>
				runtime
					.runPromise(handleRequest(req, clientAddress))
					// Safety net: handleRequest is typed as never-failing, so this only
					// fires on defects (bugs in Effect itself, OOM, etc.)
					.catch((error) =>
						defectResponse(runtime, "unhandled request defect", error),
					),
		});
		yield* Effect.log(`shuriken-ts listening on :${port}`);

		// Dedicated metrics listener — separate port keeps the Prometheus endpoint
		// off the public HTTP surface (and thus off the ingress). Runs under the
		// same runtime so its snapshot reflects metrics recorded by request handling.
		if (metrics.enabled) {
			yield* listener.serve({
				hostname: host,
				port: metrics.port,
				handler: (req) =>
					runtime
						.runPromise(metricsHandler(req, new URL(req.url)))
						.catch((error) =>
							defectResponse(runtime, "metrics endpoint defect", error),
						),
			});
			yield* Effect.log(`shuriken-ts metrics on :${metrics.port}/metrics`);
		}
	}),
).pipe(
	Layer.provide(
		Layer.mergeAll(
			Logger.layer([Logger.consolePretty()]),
			LogLevelLive,
			AppConfigLive,
		),
	),
);
