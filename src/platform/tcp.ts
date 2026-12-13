// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createServer, type Socket } from "node:net";
import { Context, Effect, Layer, type Scope } from "effect";
import { InternalError } from "#src/domain/errors.ts";

/** One accepted TCP connection */
export interface TcpConnection {
	/** The bytes the peer sends, ending when it closes its side */
	readonly readable: AsyncIterable<Uint8Array>;
	/** Resolves once the bytes are handed to the socket; rejects if it is gone */
	readonly write: (bytes: Uint8Array) => Promise<void>;
	/** Ends the connection after any pending writes */
	readonly close: () => void;
}

export interface TcpServerShape {
	/** Accepts connections on host:port until the scope closes */
	readonly listen: (options: {
		readonly host: string;
		readonly port: number;
		readonly onConnection: (connection: TcpConnection) => void;
	}) => Effect.Effect<void, InternalError, Scope.Scope>;
}

export class TcpServer extends Context.Service<TcpServer, TcpServerShape>()(
	"TcpServer",
) {}

const connectionOf = (socket: Socket): TcpConnection => ({
	readable: socket,
	write: (bytes) =>
		new Promise((resolve, reject) => {
			socket.write(bytes, (error) =>
				error === undefined || error === null ? resolve() : reject(error),
			);
		}),
	close: () => {
		socket.end();
	},
});

export const TcpServerLive = Layer.succeed(TcpServer, {
	listen: ({ host, port, onConnection }) =>
		Effect.acquireRelease(
			Effect.callback<ReturnType<typeof createServer>, InternalError>(
				(resume) => {
					const server = createServer((socket) => {
						socket.on("error", () => undefined); // reaches the reader through `readable`; unlistened it would crash the process
						onConnection(connectionOf(socket));
					});
					server.once("error", (cause) =>
						resume(Effect.fail(new InternalError({ cause }))),
					);
					server.listen(port, host, () => resume(Effect.succeed(server)));
				},
			),
			(server) => Effect.sync(() => server.close()),
		).pipe(Effect.asVoid),
});
