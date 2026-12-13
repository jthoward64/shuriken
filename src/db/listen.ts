// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { PgClient } from "@effect/sql-pg";
import { type Duration, Effect, Queue, Schedule, type Scope } from "effect";

/**
 * Offers to `signal` once per notification on `channel`, in a fiber of the
 * current scope. A dropped LISTEN connection is logged under `label` and
 * re-established after `reconnectDelay`.
 */
export const forwardNotifications = (
	channel: string,
	signal: Queue.Enqueue<void>,
	reconnectDelay: Duration.Input,
	label: string,
): Effect.Effect<void, never, PgClient.PgClient | Scope.Scope> =>
	Effect.gen(function* () {
		const sql = yield* PgClient.PgClient;
		const notifications = yield* sql.listen(channel);
		return yield* Queue.take(notifications).pipe(
			Effect.andThen(Queue.offer(signal, undefined)),
			Effect.forever,
		);
	}).pipe(
		Effect.scoped,
		Effect.catchCause((cause) =>
			Effect.logWarning(`${label}: dropped, reconnecting`, { cause }),
		),
		Effect.repeat(Schedule.spaced(reconnectDelay)),
		Effect.forkScoped,
		Effect.asVoid,
	);
