// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { serve } from "@hono/node-server";
import { Effect, Layer } from "effect";
import { InternalError } from "#src/domain/errors.ts";
import { HttpListener } from "./http-listener.ts";

export const HttpListenerNode = Layer.succeed(HttpListener, {
	serve: ({ hostname, port, handler }) =>
		Effect.acquireRelease(
			Effect.callback<ReturnType<typeof serve>, InternalError>((resume) => {
				const server = serve(
					{
						hostname,
						port,
						fetch: (request, { incoming }) =>
							handler(request, incoming.socket.remoteAddress),
					},
					() => resume(Effect.succeed(server)),
				);
				server.once("error", (cause) =>
					resume(Effect.fail(new InternalError({ cause }))),
				);
			}),
			(server) =>
				Effect.callback<void>((resume) => {
					server.close(() => resume(Effect.void));
				}),
		).pipe(Effect.asVoid),
});
