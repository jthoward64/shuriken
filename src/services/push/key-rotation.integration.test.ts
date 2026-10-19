// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Layer, ManagedRuntime, Option, Redacted } from "effect";
import { Temporal } from "temporal-polyfill";
import { AppConfigService, type AppConfigType } from "#src/config.ts";
import { toBase64Url } from "#src/data/base64url.ts";
import { PrincipalId } from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email } from "#src/domain/types/strings.ts";
import { ProvisioningService } from "#src/services/provisioning/index.ts";
import { broadcastKeyRotation } from "#src/services/push/key-rotation.ts";
import { parsePushResourceUrl } from "#src/services/push/push-resource-url.ts";
import { PushRepository } from "#src/services/push/repository.ts";
import { resolveKeyMaterial } from "#src/services/push/server-key.ts";
import { PushService } from "#src/services/push/service.ts";
import { generateVapidKeyPair } from "#src/services/push/webpush/keys.ts";
import { makeTestConfig } from "#src/testing/config.ts";
import {
	type Captured,
	capturingTransport,
	decryptPushBody,
	makeClientKeys,
} from "#src/testing/push.ts";
import { makeScriptRunnerLayer } from "#src/testing/script-runner/layer.ts";

// ---------------------------------------------------------------------------
// VAPID key rotation (draft section 6.2.1)
// ---------------------------------------------------------------------------

const configWithVapid = (
	publicKey: string,
	privateKey: string,
): AppConfigType => {
	const base = makeTestConfig();
	return {
		...base,
		push: {
			...base.push,
			vapidPublicKey: publicKey,
			vapidPrivateKey: Redacted.make(privateKey),
		},
	};
};

describe("VAPID key rotation", () => {
	it("elects exactly one replica to broadcast", async () => {
		// The stored key is the claim: whichever swap lands owns the broadcast,
		// so a cluster sends one notice rather than one per replica
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const repo = yield* PushRepository;
					const stored = Option.getOrThrow(
						yield* repo.findServerKey.pipe(Effect.orDie),
					);
					const next = yield* generateVapidKeyPair().pipe(Effect.orDie);
					const [first, second] = yield* Effect.all(
						[
							repo.rotateVapidKey(stored.vapidPublicKey, {
								publicKey: next.publicKey,
								privateKey: Redacted.make(next.privateKey),
							}),
							repo.rotateVapidKey(stored.vapidPublicKey, {
								publicKey: next.publicKey,
								privateKey: Redacted.make(next.privateKey),
							}),
						],
						{ concurrency: 2 },
					).pipe(Effect.orDie);
					const after = Option.getOrThrow(
						yield* repo.findServerKey.pipe(Effect.orDie),
					);
					return { first, second, stored, after, expected: next.publicKey };
				}).pipe(Effect.orDie),
			);
			expect([result.first, result.second].filter(Boolean)).toHaveLength(1);
			expect(result.after.vapidPublicKey).toBe(result.expected);
		} finally {
			await runtime.dispose();
		}
	});

	it("reports the superseded key when configuration names a new one", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const repo = yield* PushRepository;
					const stored = Option.getOrThrow(
						yield* repo.findServerKey.pipe(Effect.orDie),
					);
					const next = yield* generateVapidKeyPair().pipe(Effect.orDie);
					const rotated = yield* resolveKeyMaterial().pipe(
						Effect.provideService(
							AppConfigService,
							configWithVapid(next.publicKey, next.privateKey),
						),
						Effect.orDie,
					);
					// A second resolve finds the key already in place, so it is
					// not a rotation any more
					const settled = yield* resolveKeyMaterial().pipe(
						Effect.provideService(
							AppConfigService,
							configWithVapid(next.publicKey, next.privateKey),
						),
						Effect.orDie,
					);
					return { stored, rotated, settled, expected: next.publicKey };
				}).pipe(Effect.orDie),
			);
			expect(result.rotated.material.vapidPublicKey).toBe(result.expected);
			// The old key comes back so the broadcast can be signed with it
			expect(Option.getOrThrow(result.rotated.rotatedFrom).vapidPublicKey).toBe(
				result.stored.vapidPublicKey,
			);
			expect(result.settled.rotatedFrom).toEqual(Option.none());
		} finally {
			await runtime.dispose();
		}
	});

	it("tells every live subscription, signed with the key going away", async () => {
		const client = await makeClientKeys();
		const captured: Array<Captured> = [];
		const oldKeys = await Effect.runPromise(generateVapidKeyPair());
		const runtime = ManagedRuntime.make(
			Layer.mergeAll(makeScriptRunnerLayer(), capturingTransport(captured)),
		);
		try {
			await runtime.runPromise(
				Effect.gen(function* () {
					const prov = yield* ProvisioningService;
					const alice = yield* prov
						.provisionUser({
							email: Email("alice@example.com"),
							name: "Alice",
							slug: Slug("alice"),
						})
						.pipe(Effect.orDie);
					const repo = yield* PushRepository;
					yield* repo
						.upsertSubscription({
							resource: {
								resourceType: "collection",
								resourceId: alice.calendar.id,
							},
							ownerPrincipalId: PrincipalId(alice.user.principal.id),
							pushResource: Option.getOrThrow(
								parsePushResourceUrl("https://up.example.net/rotate"),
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

					const push = yield* PushService;
					yield* broadcastKeyRotation().pipe(
						Effect.provideService(PushService, {
							...push,
							rotatedFrom: Option.some({
								vapidPublicKey: oldKeys.publicKey,
								vapidPrivateKey: oldKeys.privateKey,
								topicKey: push.keyMaterial.topicKey,
							}),
						}),
						Effect.orDie,
					);
				}).pipe(Effect.orDie),
			);

			expect(captured).toHaveLength(1);
			const message = captured[0];
			if (message === undefined) {
				throw new Error("no rotation notice was sent");
			}
			// Signed with the superseded key, since that is what the client's
			// subscription is still bound to
			expect(message.headers.get("authorization")).toContain(
				`k=${oldKeys.publicKey}`,
			);
			const decrypted = await decryptPushBody(
				message.body,
				client.pair.privateKey,
				client.raw,
				client.authSecret,
			);
			expect(decrypted).toContain("<P:transports/>");
			// Section 6.2.1: a key-rotation message carries no topic
			expect(decrypted).not.toContain("topic");
		} finally {
			await runtime.dispose();
		}
	});

	it("does nothing when no rotation happened", async () => {
		const captured: Array<Captured> = [];
		const runtime = ManagedRuntime.make(
			Layer.mergeAll(makeScriptRunnerLayer(), capturingTransport(captured)),
		);
		try {
			await runtime.runPromise(broadcastKeyRotation().pipe(Effect.orDie));
			expect(captured).toHaveLength(0);
		} finally {
			await runtime.dispose();
		}
	});
});
