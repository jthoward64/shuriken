// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// The WebDAV-Push delivery worker.
//
// Two fibers, both scoped to the runtime:
//
//   Listener  LISTENs on a Postgres channel the triggers NOTIFY. On the first
//             notification it waits out the debounce window, then drains. A
//             bulk write arrives as a burst of notifications; waiting collapses
//             the burst into one pass instead of waking the runtime per row.
//
//   Sweeper   A slower loop that expires old subscriptions, reaps ones that
//             have been failing past the tolerance window (section 4.4), and
//             drains as a safety net in case a notification was missed while
//             the listener was reconnecting.
//
// `PgClient.listen` takes its own connection, so the LISTEN never occupies a
// pool slot that queries need, and the channel is what the push triggers
// signal - see the push triggers migration.
// ---------------------------------------------------------------------------

import { PgClient } from "@effect/sql-pg";
import { Duration, Effect, Layer, Queue, Schedule, Stream } from "effect";
import { Temporal } from "temporal-polyfill";
import { AppConfigService } from "#src/config.ts";
import { drainOnce } from "#src/services/push/drain.ts";
import { broadcastKeyRotation } from "#src/services/push/key-rotation.ts";
import { PushRepository } from "#src/services/push/repository.ts";

/** Matches the channel name in the push triggers migration */
const CHANNEL = "shuriken_push";

const HOURS_PER_DAY = 24;

/** How long to wait before reconnecting a dropped LISTEN */
const RECONNECT_DELAY_MS = 5000;

/**
 * Keeps draining while a pass comes back full. A large import can leave more
 * pending than one batch covers, and waiting for the next notification to
 * clear the rest would stall it behind whatever writes next.
 */
const drainUntilQuiet = Effect.fn("push.drainUntilQuiet")(function* () {
	const config = yield* AppConfigService;
	for (;;) {
		const claimed = yield* drainOnce();
		if (claimed < config.push.drainBatchSize) {
			return;
		}
	}
});

/** Expiry and failure housekeeping, plus a drain in case a NOTIFY was lost */
const sweepOnce = Effect.fn("push.sweepOnce")(function* () {
	const config = yield* AppConfigService;
	const repo = yield* PushRepository;
	const now = Temporal.Now.instant();

	// Section 3.4: an expired subscription MUST NOT be notified
	const expired = yield* repo.deleteExpired(now);
	const reaped = yield* repo.deleteStaleFailing(
		now.subtract({
			hours: config.push.invalidRetentionDays * HOURS_PER_DAY,
		}),
	);
	if (expired > 0 || reaped > 0) {
		yield* Effect.logInfo("push.sweep: removed subscriptions", {
			expired,
			reaped,
		});
	}
	yield* drainUntilQuiet();
});

const startListener = Effect.fn("push.startListener")(function* () {
	const config = yield* AppConfigService;
	const sql = yield* PgClient.PgClient;

	// Sliding capacity 1: the burst's job is only to say "there is work", so
	// extra notifications during a pass can be dropped rather than queued
	const signal = yield* Queue.sliding<void>(1);

	yield* sql.listen(CHANNEL).pipe(
		Stream.runForEach(() => Queue.offer(signal, undefined)),
		Effect.catchCause((cause) =>
			Effect.logWarning("push.listen: dropped, reconnecting", { cause }),
		),
		Effect.repeat(Schedule.spaced(Duration.millis(RECONNECT_DELAY_MS))),
		Effect.forkScoped,
	);

	yield* Effect.gen(function* () {
		yield* Queue.take(signal);
		// Let the rest of the burst land before claiming anything
		yield* Effect.sleep(Duration.millis(config.push.debounceMs));
		yield* drainUntilQuiet();
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.logWarning("push.drain: pass failed", { cause }),
		),
		Effect.forever,
		Effect.forkScoped,
	);
});

const startPushFibers = Effect.fn("push.startFibers")(function* (
	sweepIntervalS: number,
	debounceMs: number,
) {
	yield* Effect.logInfo("scheduler.push: starting delivery fibers", {
		debounceMs,
		sweepIntervalS,
	});
	yield* startListener();
	yield* broadcastKeyRotation().pipe(
		Effect.catchCause((cause) =>
			Effect.logWarning("push.vapid: rotation broadcast failed", { cause }),
		),
		Effect.forkScoped,
	);
	yield* sweepOnce().pipe(
		Effect.catchCause((cause) =>
			Effect.logWarning("scheduler.push: sweep failed", { cause }),
		),
		Effect.repeat(Schedule.spaced(Duration.seconds(sweepIntervalS))),
		Effect.forkScoped,
	);
});

/**
 * No-op when push is disabled, the way TrashPurgeLayer stands down when trash
 * retention is off: the DAV edge still answers, but nothing is delivered.
 */
export const PushWorkerLayer = Layer.unwrap(
	Effect.gen(function* () {
		const config = yield* AppConfigService;
		return config.push.enabled
			? Layer.effectDiscard(
					startPushFibers(config.push.sweepIntervalS, config.push.debounceMs),
				)
			: Layer.empty;
	}),
);
