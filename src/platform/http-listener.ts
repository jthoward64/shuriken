// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Context, type Effect, type Scope } from "effect";
import type { InternalError } from "#src/domain/errors.ts";

/** Answers one request; `clientAddress` is the peer's IP when the transport knows it */
export type RequestHandler = (
	request: Request,
	clientAddress: string | undefined,
) => Promise<Response>;

export interface ServeOptions {
	readonly hostname: string;
	readonly port: number;
	readonly handler: RequestHandler;
}

export interface HttpListenerShape {
	/** Serves `handler` on hostname:port until the scope closes */
	readonly serve: (
		options: ServeOptions,
	) => Effect.Effect<void, InternalError, Scope.Scope>;
}

/** The runtime's HTTP server; each runtime entry point provides its own */
export class HttpListener extends Context.Service<
	HttpListener,
	HttpListenerShape
>()("HttpListener") {}
