// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Duration, Option, Result } from "effect";
import type { Temporal } from "temporal-polyfill";
import type { InternalError } from "#src/domain/errors.ts";
import type { SendOutcome } from "#src/services/mailer/service.ts";
import {
	type AttemptOutcome,
	attemptDelivered,
	attemptFailed,
	attemptRetry,
} from "./attempt-outcome.ts";
import {
	SCHED_STATUS_FAILED,
	SCHED_STATUS_NO_ROUTE,
	SCHED_STATUS_SENT,
} from "./sor-patch.ts";

/** What sending one message to its one recipient came to */
export type SendResult =
	| { readonly kind: "sent" }
	| { readonly kind: "rejected"; readonly reason: string }
	| { readonly kind: "disabled" }
	| { readonly kind: "transient"; readonly reason: string };

// nodemailer's SMTP reply code on a failed send; 5xx is permanent (RFC 5321 §4.2.1)
const responseCodeOf = (cause: unknown): Option.Option<number> =>
	typeof cause === "object" &&
	cause !== null &&
	"responseCode" in cause &&
	typeof cause.responseCode === "number"
		? Option.some(cause.responseCode)
		: Option.none();

// The range of SMTP reply codes that are permanent failures
const PERMANENT_FIRST = 500;
const PERMANENT_LAST = 599;

const isPermanent = (code: number): boolean =>
	code >= PERMANENT_FIRST && code <= PERMANENT_LAST;

const reasonOf = (cause: unknown): string =>
	cause instanceof Error ? cause.message : String(cause);

/** A mailer send for one recipient, as `sent`, `rejected` (permanently), `disabled` (no mail transport) or `transient` */
export const classifySend = (
	result: Result.Result<SendOutcome | null, InternalError>,
	recipient: string,
): SendResult =>
	Result.match(result, {
		onSuccess: (outcome): SendResult =>
			outcome === null
				? { kind: "disabled" }
				: outcome.accepted.some(
							(a) => a.toLowerCase() === recipient.toLowerCase(),
						)
					? { kind: "sent" }
					: { kind: "rejected", reason: "recipient not accepted" },
		onFailure: (error): SendResult =>
			Option.match(responseCodeOf(error.cause), {
				onNone: () => ({ kind: "transient", reason: reasonOf(error.cause) }),
				onSome: (code) =>
					isPermanent(code)
						? { kind: "rejected", reason: reasonOf(error.cause) }
						: { kind: "transient", reason: reasonOf(error.cause) },
			}),
	});

/** Waits before each retry of a transient failure; once spent, the message fails */
const FIRST_RETRY_MINUTES = 1;
const SECOND_RETRY_MINUTES = 5;
const THIRD_RETRY_MINUTES = 15;
const FOURTH_RETRY_MINUTES = 60;
const FIFTH_RETRY_MINUTES = 240;
export const RETRY_DELAYS: ReadonlyArray<Duration.Duration> = [
	FIRST_RETRY_MINUTES,
	SECOND_RETRY_MINUTES,
	THIRD_RETRY_MINUTES,
	FOURTH_RETRY_MINUTES,
	FIFTH_RETRY_MINUTES,
].map(Duration.minutes);

/** An attempt's recorded outcome and the SCHEDULE-STATUS it leaves on the stored object, if it changes one */
export interface Delivery {
	readonly outcome: AttemptOutcome;
	readonly scheduleStatus: Option.Option<string>;
}

/**
 * The delivery an attempt comes to (RFC 6638 §3.2.9): `1.1` once sent (iMIP
 * gives no delivery receipt), `5.2` when it cannot be delivered, a retry
 * leaving `1.0` in place while delays remain, then `5.1`.
 */
export const deliveryFor = (
	result: SendResult,
	attempts: number,
	now: Temporal.Instant,
): Delivery => {
	if (result.kind === "sent") {
		return {
			outcome: attemptDelivered(),
			scheduleStatus: Option.some(SCHED_STATUS_SENT),
		};
	}
	if (result.kind === "disabled") {
		return {
			outcome: attemptFailed("mail is disabled"),
			scheduleStatus: Option.some(SCHED_STATUS_NO_ROUTE),
		};
	}
	if (result.kind === "rejected") {
		return {
			outcome: attemptFailed(result.reason),
			scheduleStatus: Option.some(SCHED_STATUS_NO_ROUTE),
		};
	}
	return Option.match(Option.fromNullishOr(RETRY_DELAYS[attempts - 1]), {
		onNone: () => ({
			outcome: attemptFailed(result.reason),
			scheduleStatus: Option.some(SCHED_STATUS_FAILED),
		}),
		onSome: (delay) => ({
			outcome: attemptRetry(
				now.add({ milliseconds: Duration.toMillis(delay) }),
				result.reason,
			),
			scheduleStatus: Option.none(),
		}),
	});
};
