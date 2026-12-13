// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Duration, Effect, Layer, Schedule } from "effect";
import { AppConfigService } from "#src/config.ts";
import { traced } from "#src/observability/traced.ts";
import { ExternalCalendarRepository } from "./repository.ts";
import { ExternalCalendarSyncService } from "./sync.ts";

// ---------------------------------------------------------------------------
// ExternalCalendarSchedulerLayer — in-process polling fiber.
//
// Spawned at app boot, scoped to the runtime's lifetime. Every
// `schedulerTickS` seconds it asks `ExternalCalendarRepository.findDue` for
// rows whose `last_sync_at + sync_interval_s < now`, and then calls
// `ExternalCalendarSyncService.syncOne` for each (bounded parallelism).
//
// Per-row failures are recorded on the row itself by `syncOne`; the fiber
// never aborts on a single bad feed. If the fiber itself crashes (a defect
// in our code, not a sync error) we log and continue rather than tearing
// down the server.
// ---------------------------------------------------------------------------

/** One scheduler pass: sync every subscription whose interval has elapsed */
const tickAll = traced("scheduler.external.tickAll")(function* () {
	const repo = yield* ExternalCalendarRepository;
	const sync = yield* ExternalCalendarSyncService;
	const config = yield* AppConfigService;
	const now = Temporal.Now.instant();
	const due = yield* repo.findDue(now);
	if (due.length === 0) {
		yield* Effect.logTrace("scheduler.external: nothing due");
		return;
	}
	yield* Effect.logDebug("scheduler.external: fetching due rows", {
		count: due.length,
	});
	yield* Effect.forEach(due, (row) => sync.syncOne(row.id), {
		concurrency: config.externalCalendar.fetchConcurrency,
		discard: true,
	});
});

export const ExternalCalendarSchedulerLayer = Layer.effectDiscard(
	Effect.gen(function* () {
		const config = yield* AppConfigService;
		const tick = config.externalCalendar.schedulerTickS;
		yield* Effect.logInfo("scheduler.external: starting polling fiber", {
			tickS: tick,
		});
		yield* tickAll().pipe(
			// `catchAllCause` keeps the fiber alive across defects too — a
			// rogue exception in one tick mustn't kill the whole scheduler.
			Effect.catchCause((cause) =>
				Effect.logError("scheduler.external: tick failed", { cause }),
			),
			Effect.repeat(Schedule.spaced(Duration.seconds(tick))),
			Effect.forkScoped,
		);
	}),
);
