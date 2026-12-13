// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// The iMIP outbox worker.
//
//   Listener  LISTENs on the channel the outbox trigger NOTIFYs, waits out a
//             short debounce so a burst of queued messages drains in one pass.
//
//   Sweeper   Drains every minute, so messages pending across a restart, ones
//             whose retry has come due, and ones whose claim lease ran out
//             still go out.
// ---------------------------------------------------------------------------

import { PgClient } from "@effect/sql-pg";
import { Duration, Effect, Layer, Queue, Schedule, Stream } from "effect";
import { traced } from "#src/observability/traced.ts";
import { OUTBOX_BATCH_SIZE } from "./outbox-delivery.ts";
import { SchedulingService } from "./service.ts";

/** Matches the channel in the imip_outbox_notify migration */
const CHANNEL = "shuriken_imip";

const DEBOUNCE_MS = 250;
const RECONNECT_DELAY_S = 5;

const DEBOUNCE = Duration.millis(DEBOUNCE_MS);
const SWEEP_INTERVAL = Duration.minutes(1);
const RECONNECT_DELAY = Duration.seconds(RECONNECT_DELAY_S);

/** Keeps draining while a pass comes back full */
const drainUntilQuiet = traced("scheduling.outbox.drainUntilQuiet")(
	function* () {
		const scheduling = yield* SchedulingService;
		for (;;) {
			const claimed = yield* scheduling.drainOutbox();
			if (claimed < OUTBOX_BATCH_SIZE) {
				return;
			}
		}
	},
);

const startListener = traced("scheduling.outbox.startListener")(function* () {
	const sql = yield* PgClient.PgClient;
	// Sliding capacity 1: a notification only says "there is work"
	const signal = yield* Queue.sliding<void>(1);

	yield* sql.listen(CHANNEL).pipe(
		Stream.runForEach(() => Queue.offer(signal, undefined)),
		Effect.catchCause((cause) =>
			Effect.logWarning("scheduling.outbox.listen: dropped, reconnecting", {
				cause,
			}),
		),
		Effect.repeat(Schedule.spaced(RECONNECT_DELAY)),
		Effect.forkScoped,
	);

	yield* Effect.gen(function* () {
		yield* Queue.take(signal);
		yield* Effect.sleep(DEBOUNCE);
		yield* drainUntilQuiet();
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.logWarning("scheduling.outbox.drain: pass failed", { cause }),
		),
		Effect.forever,
		Effect.forkScoped,
	);
});

const startOutboxFibers = traced("scheduling.outbox.startFibers")(function* () {
	yield* Effect.logInfo("scheduler.imip: starting outbox fibers");
	yield* startListener();
	yield* drainUntilQuiet().pipe(
		Effect.catchCause((cause) =>
			Effect.logWarning("scheduling.outbox.sweep: failed", { cause }),
		),
		Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)),
		Effect.forkScoped,
	);
});

/** Runs whether or not mail is enabled: without a transport, queued messages fail with 5.2 instead of waiting */
export const ImipOutboxWorkerLayer = Layer.effectDiscard(startOutboxFibers());
