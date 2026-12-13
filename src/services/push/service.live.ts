// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer, Option } from "effect";
import { AppConfigService } from "#src/config.ts";
import type { PrincipalId, PushSubscriptionId } from "#src/domain/ids.ts";
import { traced } from "#src/observability/traced.ts";
import {
	negotiateRegistration,
	type ParsedRegistration,
} from "#src/services/push/register.ts";
import { PushRepository } from "#src/services/push/repository.ts";
import {
	capabilitiesFor,
	type PushResource,
	toResourceRow,
} from "#src/services/push/resource.ts";
import {
	resolveKeyMaterial,
	vapidSubject,
} from "#src/services/push/server-key.ts";
import {
	type PushKeyMaterial,
	type PushResourceDescription,
	PushService,
} from "#src/services/push/service.ts";
import { deriveTopic } from "#src/services/push/topic.ts";
import { makeVapidSigner } from "#src/services/push/webpush/vapid.ts";

// ---------------------------------------------------------------------------
// PushService — registration, description, and the server's key material
// ---------------------------------------------------------------------------

const HOURS_PER_DAY = 24;

/**
 * Draft section 3.4: the server takes the requested expiry into account but
 * may impose its own rules. A client asking for longer than the configured
 * ceiling gets the ceiling; one asking for less gets what it asked for, since
 * a short-lived registration is the client's own business; one asking for
 * nothing gets the default.
 */
const grantExpiry = (
	requested: Option.Option<Temporal.Instant>,
	now: Temporal.Instant,
	defaultDays: number,
	maxDays: number,
): Temporal.Instant => {
	const ceiling = now.add({ hours: maxDays * HOURS_PER_DAY });
	return Option.match(requested, {
		onNone: () => now.add({ hours: defaultDays * HOURS_PER_DAY }),
		onSome: (want) =>
			Temporal.Instant.compare(want, ceiling) > 0 ? ceiling : want,
	});
};

export const PushServiceLive = Layer.effect(
	PushService,
	Effect.gen(function* () {
		const repo = yield* PushRepository;
		const config = yield* AppConfigService;
		// Resolved once: the keys are fixed for the life of the process, and a
		// per-request lookup would put a database round trip on every PROPFIND
		// that asks for the push properties.
		const resolved = yield* resolveKeyMaterial();
		const keyMaterial: PushKeyMaterial = resolved.material;
		const vapidSigner = yield* makeVapidSigner(
			keyMaterial.vapidPublicKey,
			keyMaterial.vapidPrivateKey,
			vapidSubject(config),
		);

		const topicFor = (resource: PushResource) =>
			deriveTopic(keyMaterial.topicKey, toResourceRow(resource));

		const describe = traced("PushService.describe")(function* (
			resource: PushResource,
		) {
			return {
				topic: yield* topicFor(resource),
				vapidPublicKey: keyMaterial.vapidPublicKey,
				capabilities: capabilitiesFor(resource),
			} satisfies PushResourceDescription;
		});

		const register = traced("PushService.register")(function* (
			resource: PushResource,
			ownerPrincipalId: PrincipalId,
			parsed: ParsedRegistration,
		) {
			const triggers = yield* negotiateRegistration(
				{
					contentDepth: parsed.contentDepth,
					propertyDepth: parsed.propertyDepth,
				},
				resource,
			);
			const expiresAt = grantExpiry(
				parsed.requestedExpiry,
				Temporal.Now.instant(),
				config.push.defaultExpiryDays,
				config.push.maxExpiryDays,
			);
			const subscription = yield* repo.upsertSubscription({
				resource: toResourceRow(resource),
				ownerPrincipalId,
				pushResource: parsed.pushResource,
				contentEncoding: parsed.contentEncoding,
				p256dh: parsed.p256dh,
				authSecret: parsed.authSecret,
				contentDepth: triggers.contentDepth,
				propertyDepth: triggers.propertyDepth,
				propertyProps: parsed.propertyProps,
				expiresAt,
			});
			yield* Effect.logDebug("push.registered", {
				subscriptionId: subscription.id,
				resource: toResourceRow(resource),
				expiresAt: expiresAt.toString(),
			});
			return { subscription, expiresAt };
		});

		return {
			keyMaterial,
			vapidSigner,
			rotatedFrom: resolved.rotatedFrom,
			topicFor,
			describe,
			register,
			unregister: (id: PushSubscriptionId, ownerPrincipalId: PrincipalId) =>
				repo.deleteSubscription(id, ownerPrincipalId),
			ownedRegistrations: (
				ids: ReadonlyArray<PushSubscriptionId>,
				ownerPrincipalId: PrincipalId,
			) => repo.filterOwnedSubscriptions(ids, ownerPrincipalId),
		};
	}),
);
