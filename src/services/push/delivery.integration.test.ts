// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Layer, ManagedRuntime, Option } from "effect";
import { Temporal } from "temporal-polyfill";
import { toBase64Url } from "#src/data/base64url.ts";

import { pushOutbox } from "#src/db/drizzle/schema/push.ts";
import { runDbQuery } from "#src/db/query.ts";
import { CollectionId, PrincipalId } from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email } from "#src/domain/types/strings.ts";
import { importIcs } from "#src/services/cal-edit/import-ics.ts";
import { ProvisioningService } from "#src/services/provisioning/index.ts";
import type { DeliveryOutcome } from "#src/services/push/delivery.ts";
import { drainOnce } from "#src/services/push/drain.ts";
import { parsePushResourceUrl } from "#src/services/push/push-resource-url.ts";
import { PushRepository } from "#src/services/push/repository.ts";
import { PushService } from "#src/services/push/service.ts";
import {
	type Captured,
	capturingTransport,
	decryptPushBody,
	makeClientKeys,
} from "#src/testing/push.ts";
import { makeScriptRunnerLayer } from "#src/testing/script-runner/layer.ts";

// ---------------------------------------------------------------------------
// The delivery pipeline from a real write to an encrypted message: trigger,
// outbox, claim, merge, recipient selection and RFC 8291 encryption all run for
// real. The test owns the subscription's private key, so it decrypts what the
// transport was handed rather than trusting a status code.
//
// The drain is invoked directly here. e2e.integration.test.ts covers the same
// path driven by the listener fiber off a LISTEN/NOTIFY.
// ---------------------------------------------------------------------------

const VAPID_SCHEME_RE = /^vapid t=/u;

const ICS = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//test//EN
BEGIN:VEVENT
UID:delivered@test
DTSTAMP:20260101T000000Z
DTSTART:20260601T120000Z
DTEND:20260601T130000Z
SUMMARY:Delivered
END:VEVENT
END:VCALENDAR
`;

/** Provisions a user and registers one subscription on their calendar */
const seedSubscription = Effect.fn("push.test.seedSubscription")(function* (
	client: Awaited<ReturnType<typeof makeClientKeys>>,
) {
	const prov = yield* ProvisioningService;
	const alice = yield* prov
		.provisionUser({
			email: Email("alice@example.com"),
			name: "Alice",
			slug: Slug("alice"),
		})
		.pipe(Effect.orDie);
	const calendarId = CollectionId(alice.calendar.id);
	const repo = yield* PushRepository;
	const subscription = yield* repo
		.upsertSubscription({
			resource: { resourceType: "collection", resourceId: calendarId },
			ownerPrincipalId: PrincipalId(alice.user.principal.id),
			pushResource: Option.getOrThrow(
				parsePushResourceUrl("https://up.example.net/endpoint"),
			),
			contentEncoding: "aes128gcm",
			p256dh: toBase64Url(client.raw),
			authSecret: toBase64Url(client.authSecret),
			contentDepth: Option.some(1),
			propertyDepth: Option.none(),
			propertyProps: Option.none(),
			expiresAt: Temporal.Now.instant().add({ hours: 24 }),
		})
		.pipe(Effect.orDie);
	return { calendarId, subscription };
});

/**
 * Drives one real change through the pipeline with the transport answering a
 * chosen way, and reports what became of the subscription.
 */
const runOneDelivery = async (outcome: DeliveryOutcome) => {
	const client = await makeClientKeys();
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(makeScriptRunnerLayer(), capturingTransport([], outcome)),
	);
	try {
		return await runtime.runPromise(
			Effect.gen(function* () {
				const { calendarId } = yield* seedSubscription(client);
				yield* runDbQuery((db) => db.delete(pushOutbox));
				yield* importIcs(calendarId, ICS, "skip").pipe(Effect.orDie);
				yield* drainOnce().pipe(Effect.orDie);
				const repo = yield* PushRepository;
				const survivors = yield* repo
					.listSubscriptionsForResource(
						{ resourceType: "collection", resourceId: calendarId },
						Temporal.Now.instant(),
					)
					.pipe(Effect.orDie);
				return { survivors };
			}).pipe(Effect.orDie),
		);
	} finally {
		await runtime.dispose();
	}
};

describe("push delivery", () => {
	it("encrypts a push message the subscribed client can read", async () => {
		const client = await makeClientKeys();
		const captured: Array<Captured> = [];
		const runtime = ManagedRuntime.make(
			Layer.mergeAll(makeScriptRunnerLayer(), capturingTransport(captured)),
		);
		try {
			const topic = await runtime.runPromise(
				Effect.gen(function* () {
					const prov = yield* ProvisioningService;
					const alice = yield* prov
						.provisionUser({
							email: Email("alice@example.com"),
							name: "Alice",
							slug: Slug("alice"),
						})
						.pipe(Effect.orDie);
					const calendarId = CollectionId(alice.calendar.id);
					const repo = yield* PushRepository;
					const push = yield* PushService;
					yield* repo
						.upsertSubscription({
							resource: {
								resourceType: "collection",
								resourceId: calendarId,
							},
							ownerPrincipalId: PrincipalId(alice.user.principal.id),
							pushResource: Option.getOrThrow(
								parsePushResourceUrl("https://up.example.net/endpoint"),
							),
							contentEncoding: "aes128gcm",
							p256dh: toBase64Url(client.raw),
							authSecret: toBase64Url(client.authSecret),
							contentDepth: Option.some(1),
							propertyDepth: Option.none(),
							propertyProps: Option.none(),
							expiresAt: Temporal.Now.instant().add({ hours: 24 }),
						})
						.pipe(Effect.orDie);
					yield* runDbQuery((db) => db.delete(pushOutbox));
					yield* importIcs(calendarId, ICS, "skip").pipe(Effect.orDie);
					yield* drainOnce().pipe(Effect.orDie);
					return yield* push
						.topicFor({
							kind: "collection",
							id: calendarId,
							collectionType: "calendar",
						})
						.pipe(Effect.orDie);
				}).pipe(Effect.orDie),
			);

			expect(captured).toHaveLength(1);
			const message = captured[0];
			if (message === undefined) {
				throw new Error("no push message was sent");
			}
			expect(message.endpoint.href).toBe("https://up.example.net/endpoint");
			expect(message.headers.get("content-encoding")).toBe("aes128gcm");
			expect(message.headers.get("topic")).toBe(topic);
			expect(message.headers.get("authorization")).toMatch(VAPID_SCHEME_RE);
			expect(message.headers.get("ttl")).toBe("86400");

			const decrypted = await decryptPushBody(
				message.body,
				client.pair.privateKey,
				client.raw,
				client.authSecret,
			);
			expect(decrypted).toContain(`<P:topic>${topic}</P:topic>`);
			expect(decrypted).toContain("urn:ietf:params:xml:ns:sync:");
		} finally {
			await runtime.dispose();
		}
	});

	it("unregisters an endpoint the push service says is gone", async () => {
		// Draft section 4.4: a 404 or 410 is definitive, so no tolerance
		// window applies and the subscription goes immediately
		const outcome = await runOneDelivery({ kind: "gone", status: 410 });
		expect(outcome.survivors).toHaveLength(0);
	});

	it("counts a retryable failure without dropping the subscription", async () => {
		// A throttled or briefly broken push service must not cost the client
		// its registration
		const outcome = await runOneDelivery({
			kind: "retry",
			reason: "push service returned 503",
		});
		expect(outcome.survivors).toHaveLength(1);
		expect(outcome.survivors[0]?.consecutiveFailures).toBe(1);
		expect(outcome.survivors[0]?.lastSuccessAt).toBeNull();
	});

	it("clears the failure count once delivery succeeds", async () => {
		const outcome = await runOneDelivery({ kind: "delivered" });
		expect(outcome.survivors[0]?.consecutiveFailures).toBe(0);
		expect(outcome.survivors[0]?.lastSuccessAt).not.toBeNull();
	});

	it("reaps a subscription that has been failing past the tolerance window", async () => {
		const runtime = ManagedRuntime.make(
			Layer.mergeAll(
				makeScriptRunnerLayer(),
				capturingTransport([], {
					kind: "retry",
					reason: "down",
				}),
			),
		);
		try {
			const counts = await runtime.runPromise(
				Effect.gen(function* () {
					const { calendarId } = yield* seedSubscription(
						yield* Effect.promise(() => makeClientKeys()),
					);
					yield* runDbQuery((db) => db.delete(pushOutbox));
					yield* importIcs(calendarId, ICS, "skip").pipe(Effect.orDie);
					yield* drainOnce().pipe(Effect.orDie);

					const repo = yield* PushRepository;
					// It has never succeeded, so it ages from when it was
					// registered - a cutoff before that must spare it
					const tooSoon = yield* repo
						.deleteStaleFailing(Temporal.Now.instant().subtract({ hours: 72 }))
						.pipe(Effect.orDie);
					const reaped = yield* repo
						.deleteStaleFailing(Temporal.Now.instant().add({ hours: 1 }))
						.pipe(Effect.orDie);
					return { tooSoon, reaped };
				}).pipe(Effect.orDie),
			);
			// Inside the tolerance window it survives; past it, it goes
			expect(counts.tooSoon).toBe(0);
			expect(counts.reaped).toBe(1);
		} finally {
			await runtime.dispose();
		}
	});
});
