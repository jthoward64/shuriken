// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Data, Effect, Layer, Logger } from "effect";
import { AppConfigLive, LogLevelLive } from "#src/config.ts";
import { MigrationDatabaseLive, migrateDatabase } from "#src/db/migrate.ts";
import type { HttpListener } from "#src/platform/http-listener.ts";
import { ServerLayer } from "#src/server.ts";

class UnknownCommand extends Data.TaggedError("UnknownCommand")<{
	readonly message: string;
}> {}

const BaseLive = Layer.mergeAll(
	Logger.layer([Logger.consolePretty()]),
	LogLevelLive,
	AppConfigLive,
);

// Built before anything that depends on it, so the server never starts on an unmigrated database
const MigrateLayer = Layer.effectDiscard(migrateDatabase).pipe(
	Layer.provide(MigrationDatabaseLive),
);

/**
 * The process for the command-line arguments: no command applies pending
 * migrations and then serves until interrupted; `migrate` only applies them;
 * `serve` only serves, for deployments that migrate out of band.
 */
export const program = (
	args: ReadonlyArray<string>,
	listener: Layer.Layer<HttpListener>,
): Effect.Effect<void, unknown> => {
	const [command] = args;
	if (command === "migrate") {
		return Layer.build(Layer.provide(MigrateLayer, BaseLive)).pipe(
			Effect.scoped,
			Effect.asVoid,
		);
	}
	if (command === "serve") {
		return Layer.launch(
			ServerLayer.pipe(Layer.provide(listener), Layer.provide(BaseLive)),
		);
	}
	if (command !== undefined) {
		return Effect.fail(
			new UnknownCommand({
				message: `unknown command "${command}"; expected none, "migrate" or "serve"`,
			}),
		);
	}
	return Layer.launch(
		ServerLayer.pipe(
			Layer.provide(Layer.mergeAll(listener, MigrateLayer)),
			Layer.provide(BaseLive),
		),
	);
};
