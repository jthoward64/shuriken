// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer } from "effect";
import { InternalError } from "#src/domain/errors.ts";
import { HttpListener } from "./http-listener.ts";

// Seconds a connection may sit idle; above the bulk-job event stream's 15 s heartbeat, which Bun's 10 s default would cut
const IDLE_TIMEOUT_S = 120;

export const HttpListenerBun = Layer.succeed(HttpListener, {
	serve: ({ hostname, port, handler }) =>
		Effect.try({
			try: () =>
				Bun.serve({
					hostname,
					port,
					idleTimeout: IDLE_TIMEOUT_S,
					fetch: (request, server) =>
						handler(request, server.requestIP(request)?.address),
				}),
			catch: (cause) => new InternalError({ cause }),
		}).pipe(
			Effect.tap((server) =>
				Effect.addFinalizer(() => Effect.promise(() => server.stop(true))),
			),
			Effect.asVoid,
		),
});
