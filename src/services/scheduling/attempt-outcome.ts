// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Temporal } from "temporal-polyfill";

/** What one send attempt came to: accepted, not worth repeating, or to repeat at `at` */
export type AttemptOutcome =
	| { readonly kind: "delivered" }
	| { readonly kind: "failed"; readonly reason: string }
	| {
			readonly kind: "retry";
			readonly at: Temporal.Instant;
			readonly reason: string;
	  };

export const attemptDelivered = (): AttemptOutcome => ({ kind: "delivered" });

export const attemptFailed = (reason: string): AttemptOutcome => ({
	kind: "failed",
	reason,
});

export const attemptRetry = (
	at: Temporal.Instant,
	reason: string,
): AttemptOutcome => ({ kind: "retry", at, reason });
