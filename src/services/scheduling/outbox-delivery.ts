// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Duration, Effect, Option } from "effect";
import { Temporal } from "temporal-polyfill";
import type { EntityId } from "#src/domain/ids.ts";
import type { PrincipalWithUser } from "#src/services/principal/repository.ts";
import {
	classifySend,
	deliveryFor,
	type SendResult,
} from "./delivery-outcome.ts";
import type { SchedulingDeps } from "./deps.ts";
import { patchScheduleStatuses } from "./persist.ts";
import type { ClaimedScheduleMessage } from "./types.ts";

/** Messages claimed per pass */
export const OUTBOX_BATCH_SIZE = 25;

/** How long a claimed message is held before another pass may retry it */
const CLAIM_LEASE_MINUTES = 5;
const CLAIM_LEASE = Duration.minutes(CLAIM_LEASE_MINUTES);

const MAILTO = /^mailto:/iu;

/** Record a delivery status on the recipient's ATTENDEE for a REQUEST or CANCEL, on the ORGANIZER for a REPLY */
const patchDeliveryStatus = (
	deps: SchedulingDeps,
	entityId: EntityId,
	msg: ClaimedScheduleMessage,
	status: string,
) =>
	patchScheduleStatuses(deps, entityId, [
		{
			property: msg.method === "REPLY" ? "ORGANIZER" : "ATTENDEE",
			calAddress: msg.recipient,
			status,
		},
	]);

/** A message whose sender's account is gone cannot be sent */
const missingSender = Effect.fn("SchedulingService.missingSender")(function* (
	msg: ClaimedScheduleMessage,
) {
	yield* Effect.logWarning("scheduling.outbox: sender is gone", { id: msg.id });
	const result: SendResult = {
		kind: "rejected",
		reason: "sender no longer exists",
	};
	return result;
});

/** Send a message through its sender's SMTP profile */
const sendAs = Effect.fn("SchedulingService.sendAs")(function* (
	deps: SchedulingDeps,
	msg: ClaimedScheduleMessage,
	sender: PrincipalWithUser,
) {
	const sent = yield* Effect.result(
		deps.mailer.sendForUser(
			msg.senderUserId,
			sender.user.email,
			sender.principal.displayName,
			msg.payload,
		),
	);
	return classifySend(sent, msg.recipient.replace(MAILTO, ""));
});

/** Send one claimed message, record the attempt, and patch its delivery status while it is still current */
const deliverClaimed = Effect.fn("SchedulingService.deliverClaimed")(function* (
	deps: SchedulingDeps,
	msg: ClaimedScheduleMessage,
) {
	const senderOpt = yield* deps.repo.findSender(msg.senderUserId);
	const result = yield* Option.match(senderOpt, {
		onNone: () => missingSender(msg),
		onSome: (sender) => sendAs(deps, msg, sender),
	});
	const delivery = deliveryFor(result, msg.attempts, Temporal.Now.instant());
	const current = yield* deps.repo.recordAttempt(msg.id, delivery.outcome);
	yield* Effect.logInfo("scheduling.outbox: attempt", {
		id: msg.id,
		method: msg.method,
		attempts: msg.attempts,
		result: result.kind,
		reason:
			result.kind === "rejected" || result.kind === "transient"
				? result.reason
				: undefined,
		outcome: delivery.outcome.kind,
	});
	const patch = Option.all({
		entityId: msg.entityId,
		status: delivery.scheduleStatus,
	});
	if (current && Option.isSome(patch)) {
		yield* patchDeliveryStatus(
			deps,
			patch.value.entityId,
			msg,
			patch.value.status,
		);
	}
});

/** Deliver one batch of due outbox messages, returning how many were claimed */
export const drainOutbox = Effect.fn("SchedulingService.drainOutbox")(
	function* (deps: SchedulingDeps) {
		const claimed = yield* deps.repo.claimDue(OUTBOX_BATCH_SIZE, CLAIM_LEASE);
		for (const msg of claimed) {
			yield* deliverClaimed(deps, msg).pipe(
				Effect.catchCause((cause) =>
					Effect.logWarning("scheduling.outbox: delivery failed", {
						id: msg.id,
						cause,
					}),
				),
			);
		}
		return claimed.length;
	},
);
