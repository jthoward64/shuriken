// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Draining the outbox (draft section 4.3).
//
// A burst of writes - an ICS import, a bulk delete, a subscription sync -
// leaves one outbox row per change. Sending one push message per row would
// hammer the push service and wake every subscribed phone repeatedly for a
// single logical edit, so a pass collapses each resource's rows into one
// message before fanning out.
//
// Merging has one rule that matters: a run of content updates may be reduced
// to the latest, because the newest sync token subsumes the earlier ones, but
// a property update may never be dropped, because nothing else would tell the
// client its properties changed. A resource with both pending gets a single
// message carrying both, which section 4.3 calls out as the better of the two
// permitted answers.
// ---------------------------------------------------------------------------

import { Effect, Metric, Option } from "effect";
import { Temporal } from "temporal-polyfill";
import { AppConfigService } from "#src/config.ts";
import type { PushSubscriptionId } from "#src/domain/ids.ts";
import {
	pushDeliveryDurationMs,
	pushMessagesTotal,
	pushResourcesDrained,
	trackDuration,
} from "#src/observability/metrics.ts";
import {
	type DeliveryOutcome,
	deliverPushMessage,
} from "#src/services/push/delivery.ts";
import { buildPushMessage } from "#src/services/push/message.ts";
import type {
	PushOutboxRow,
	PushSubscriptionRow,
} from "#src/services/push/repository.ts";
import { PushRepository } from "#src/services/push/repository.ts";
import type { PushResourceRow } from "#src/services/push/resource.ts";
import { PushService } from "#src/services/push/service.ts";
import { deriveTopic } from "#src/services/push/topic.ts";

/** Every pending change for one resource, reduced to what a message needs */
interface MergedUpdate {
	readonly resource: PushResourceRow;
	readonly contentUpdate: boolean;
	/** Highest sync token seen, absent when no content row carried one */
	readonly syncToken: Option.Option<number>;
	readonly propertyUpdate: boolean;
	readonly suppressed: ReadonlySet<PushSubscriptionId>;
}

const resourceKey = (resource: PushResourceRow): string =>
	`${resource.resourceType}:${resource.resourceId}`;

/** Collapses claimed rows into at most one update per resource */
/**
 * A registration is spared only when *every* change in the batch named it: one
 * change it did not suppress is still news it has not heard, so the suppressed
 * sets intersect rather than accumulate.
 */
const intersectSuppressed = (
	previous: ReadonlySet<PushSubscriptionId> | undefined,
	named: ReadonlyArray<PushSubscriptionId>,
): ReadonlySet<PushSubscriptionId> => {
	if (previous === undefined) {
		return new Set<PushSubscriptionId>(named);
	}
	const kept = new Set<PushSubscriptionId>();
	for (const id of named) {
		if (previous.has(id)) {
			kept.add(id);
		}
	}
	return kept;
};

/** The later of two sync tokens, where a missing one loses */
const laterToken = (
	previous: Option.Option<number> | undefined,
	next: Option.Option<number>,
): Option.Option<number> => {
	if (previous === undefined || Option.isNone(previous)) {
		return next;
	}
	return Option.isNone(next)
		? previous
		: Option.some(Math.max(previous.value, next.value));
};

export const mergeOutbox = (
	rows: ReadonlyArray<PushOutboxRow>,
): ReadonlyArray<MergedUpdate> => {
	const merged = new Map<string, MergedUpdate>();
	for (const row of rows) {
		const resource: PushResourceRow = {
			resourceType: row.resourceType,
			resourceId: row.resourceId,
		};
		const key = resourceKey(resource);
		const previous = merged.get(key);
		const rowToken =
			row.kind === "content" && row.syncToken !== null
				? Option.some(row.syncToken)
				: Option.none<number>();
		merged.set(key, {
			resource,
			contentUpdate:
				(previous?.contentUpdate ?? false) || row.kind === "content",
			syncToken: laterToken(previous?.syncToken, rowToken),
			propertyUpdate:
				(previous?.propertyUpdate ?? false) || row.kind === "property",
			suppressed: intersectSuppressed(
				previous?.suppressed,
				row.suppressRegistrationIds ?? [],
			),
		});
	}
	return [...merged.values()];
};

/** The subscriptions a merged update should reach */
const recipientsFor = Effect.fn("push.recipients")(function* (
	update: MergedUpdate,
	now: Temporal.Instant,
) {
	const repo = yield* PushRepository;
	const subscriptions = yield* repo.listSubscriptionsForResource(
		update.resource,
		now,
	);
	return subscriptions.filter((subscription) => {
		if (update.suppressed.has(subscription.id)) {
			return false;
		}
		// A subscription only hears about the triggers it registered for
		const wantsContent =
			update.contentUpdate && subscription.contentDepth !== null;
		const wantsProperty =
			update.propertyUpdate && subscription.propertyDepth !== null;
		return wantsContent || wantsProperty;
	});
});

/** Records what an attempt means for the subscription's future */
const applyOutcome = Effect.fn("push.applyOutcome")(function* (
	subscription: PushSubscriptionRow,
	outcome: DeliveryOutcome,
) {
	const repo = yield* PushRepository;
	if (outcome.kind === "delivered") {
		yield* repo.recordDeliverySuccess(subscription.id, Temporal.Now.instant());
		return;
	}
	if (outcome.kind === "gone") {
		// Section 4.4: the push service says this endpoint no longer exists,
		// which is definitive - no tolerance window applies
		yield* Effect.logInfo("push.deliver: endpoint gone, unregistering", {
			subscriptionId: subscription.id,
			status: outcome.status,
		});
		yield* repo.deleteSubscriptions([subscription.id]);
		return;
	}
	yield* Effect.logWarning("push.deliver: failed, will retry", {
		subscriptionId: subscription.id,
		reason: outcome.reason,
	});
	yield* repo.recordDeliveryFailure(subscription.id);
});

/** Builds and sends one merged update to one subscription */
const sendTo = Effect.fn("push.sendTo")(function* (
	update: MergedUpdate,
	subscription: PushSubscriptionRow,
	topic: string,
) {
	const push = yield* PushService;
	const body = yield* buildPushMessage({
		topic,
		contentUpdate:
			update.contentUpdate && subscription.contentDepth !== null
				? Option.some({ syncToken: update.syncToken })
				: Option.none(),
		propertyUpdate:
			update.propertyUpdate && subscription.propertyDepth !== null,
	});
	const outcome = yield* deliverPushMessage(
		{ subscription, body, topic, urgency: "normal" },
		push.vapidSigner,
	).pipe(trackDuration(pushDeliveryDurationMs));
	yield* Metric.update(
		Metric.withAttributes(pushMessagesTotal, { "push.outcome": outcome.kind }),
		1,
	);
	yield* applyOutcome(subscription, outcome);
});

/** An attempt that never reached a push service at all: bad keys, DNS, TLS */
const recordDeliveryError = Effect.fn("push.recordDeliveryError")(function* (
	subscriptionId: PushSubscriptionId,
	cause: unknown,
) {
	yield* Metric.update(
		Metric.withAttributes(pushMessagesTotal, { "push.outcome": "error" }),
		1,
	);
	yield* Effect.logWarning("push.drain: delivery errored", {
		subscriptionId,
		cause,
	});
});

/**
 * One pass: claim what is pending, merge it, and deliver. Returns the number
 * of resources claimed so the caller can tell a full batch from a quiet one.
 */
export const drainOnce = Effect.fn("push.drainOnce")(function* () {
	const config = yield* AppConfigService;
	const repo = yield* PushRepository;
	const push = yield* PushService;

	const claimed = yield* repo.claimOutbox(config.push.drainBatchSize);
	if (claimed.length === 0) {
		return 0;
	}

	const updates = mergeOutbox(claimed);
	yield* Metric.update(pushResourcesDrained, updates.length);
	const now = Temporal.Now.instant();
	yield* Effect.logDebug("push.drain: claimed", {
		rows: claimed.length,
		resources: updates.length,
	});

	for (const update of updates) {
		const topic = yield* deriveTopic(
			push.keyMaterial.topicKey,
			update.resource,
		);
		const recipients = yield* recipientsFor(update, now);
		// Each delivery is an independent network call; one failing endpoint
		// must not stop the rest of the batch
		yield* Effect.forEach(
			recipients,
			(subscription) =>
				sendTo(update, subscription, topic).pipe(
					Effect.catchCause((cause) =>
						recordDeliveryError(subscription.id, cause),
					),
				),
			{ concurrency: config.push.deliveryConcurrency, discard: true },
		);
	}
	return updates.length;
});
