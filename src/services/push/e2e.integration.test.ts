// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Layer, ManagedRuntime, Redacted } from "effect";
import { toBase64Url } from "#src/data/base64url.ts";
import { CollectionId, UserId } from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email } from "#src/domain/types/strings.ts";
import { handleRequest } from "#src/http/router.ts";
import { importIcs } from "#src/services/cal-edit/import-ics.ts";
import { ProvisioningService } from "#src/services/provisioning/index.ts";
import { PushWorkerLayer } from "#src/services/push/worker.live.ts";
import { UserService } from "#src/services/user/index.ts";
import {
	type Captured,
	capturingTransport,
	decryptPushBody,
	makeClientKeys,
} from "#src/testing/push.ts";
import { makeScriptRunnerLayer } from "#src/testing/script-runner/layer.ts";
import { mockClientAddress } from "#src/testing/script-runner/runner.ts";

// ---------------------------------------------------------------------------
// The whole loop, end to end.
//
// Nothing is invoked directly: a client registers over HTTP, mutates over HTTP,
// and the notification finds its way out on its own - Postgres trigger, outbox
// row, NOTIFY, the listener fiber's LISTEN, the debounce, the claim, the merge
// and the encryption. The test only holds a subscription keypair and reads what
// comes out the far end.
//
// PGlite implements LISTEN/NOTIFY, including from inside a trigger, so the
// listener fiber runs for real here rather than being stood in for.
//
// The one hop that is not live is the socket: a push resource must be https and
// a test cannot terminate TLS. transport.integration.test.ts covers that hop
// against a real listener.
// ---------------------------------------------------------------------------

const EVENT_ICS = (uid: string, summary: string): string =>
	[
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//test//EN",
		"BEGIN:VEVENT",
		`UID:${uid}`,
		"DTSTAMP:20260101T000000Z",
		"DTSTART:20260601T120000Z",
		"DTEND:20260601T130000Z",
		`SUMMARY:${summary}`,
		"END:VEVENT",
		"END:VCALENDAR",
	].join("\r\n");

const SET_DISPLAYNAME = `<?xml version="1.0" encoding="utf-8" ?>
<D:propertyupdate xmlns:D="DAV:">
  <D:set><D:prop><D:displayname>Renamed</D:displayname></D:prop></D:set>
</D:propertyupdate>`;

const MKCALENDAR = `<?xml version="1.0" encoding="utf-8" ?>
<C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:set><D:prop><D:displayname>Second</D:displayname></D:prop></D:set>
</C:mkcalendar>`;

const PROPFIND_TOPIC = `<?xml version="1.0" encoding="utf-8" ?>
<D:propfind xmlns:D="DAV:" xmlns:P="https://bitfire.at/webdav-push">
  <D:prop><P:topic/></D:prop>
</D:propfind>`;

const TOPIC_RE = /<P:topic>([^<]+)<\/P:topic>/u;
const SYNC_TOKEN_RE = /sync:(\d+)</u;

const ALICE_EMAIL = "alice@example.com";
const ALICE_PASSWORD = "alice-secret";
const AUTH = `Basic ${btoa(`${ALICE_EMAIL}:${ALICE_PASSWORD}`)}`;

const CALENDAR = "/dav/principals/alice/cal/primary/";
const CAL_HOME = "/dav/principals/alice/cal/";

/** One request through the real router, exactly as a client would make it */
const request = Effect.fn("push.e2e.request")(function* (
	method: string,
	path: string,
	options: { readonly body?: string; readonly contentType?: string } = {},
) {
	const headers = new Headers({ Authorization: AUTH });
	if (options.contentType !== undefined) {
		headers.set("Content-Type", options.contentType);
	}
	return yield* handleRequest(
		new Request(`http://localhost${path}`, {
			method,
			headers,
			body: options.body ?? null,
		}),
		mockClientAddress,
	);
});

const provisionAlice = Effect.fn("push.e2e.provision")(function* () {
	const provisioning = yield* ProvisioningService;
	const users = yield* UserService;
	const alice = yield* provisioning
		.provisionUser({
			email: Email(ALICE_EMAIL),
			name: "Alice",
			slug: Slug("alice"),
		})
		.pipe(Effect.orDie);
	// TestCryptoLayer stores "test:<password>", so Basic auth verifies it
	yield* users
		.addCredential(UserId(alice.user.user.id), {
			source: "local",
			authId: ALICE_EMAIL,
			password: Redacted.make(ALICE_PASSWORD),
		})
		.pipe(Effect.orDie);
	return CollectionId(alice.calendar.id);
});

/** A push-register body for a subscription the test owns the keys to */
const registerBody = (
	client: Awaited<ReturnType<typeof makeClientKeys>>,
	resource: string,
): string => `<?xml version="1.0" encoding="utf-8" ?>
<push-register xmlns="https://bitfire.at/webdav-push" xmlns:D="DAV:">
  <subscription>
    <web-push-subscription>
      <push-resource>https://up.example.net/${resource}</push-resource>
      <content-encoding>aes128gcm</content-encoding>
      <subscription-public-key type="p256dh">${toBase64Url(client.raw)}</subscription-public-key>
      <auth-secret>${toBase64Url(client.authSecret)}</auth-secret>
    </web-push-subscription>
  </subscription>
  <trigger>
    <content-update><D:depth>1</D:depth></content-update>
    <property-update><D:depth>0</D:depth></property-update>
  </trigger>
</push-register>`;

const POLL_MS = 25;
const DEADLINE_MS = 5000;
/** Long enough for a debounce plus a drain pass to have run */
const QUIET_MS = 400;

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

/** Waits for the listener fiber to push something, or gives up */
const waitForMessages = async (
	captured: ReadonlyArray<Captured>,
	count: number,
): Promise<void> => {
	const deadline = Date.now() + DEADLINE_MS;
	while (captured.length < count && Date.now() < deadline) {
		await sleep(POLL_MS);
	}
	if (captured.length < count) {
		throw new Error(
			`expected ${count} push message(s), saw ${captured.length}`,
		);
	}
};

/**
 * Lets the pipeline go quiet, then forgets what it delivered.
 *
 * Provisioning writes collections before the client has subscribed, and those
 * changes are still in the outbox when the subscription appears - so a client
 * that subscribes mid-flight can legitimately receive one notification about
 * something that happened just before it arrived. Clearing here keeps the
 * assertions below about the mutations the test actually makes.
 */
const settleWithoutClearing = async (
	captured: ReadonlyArray<Captured>,
): Promise<void> => {
	let seen = -1;
	while (seen !== captured.length) {
		seen = captured.length;
		await sleep(QUIET_MS);
	}
};

const settle = async (captured: Array<Captured>): Promise<void> => {
	await settleWithoutClearing(captured);
	captured.length = 0;
};

describe("WebDAV-Push end to end", () => {
	it("notifies a subscribed client about the changes it asked for", async () => {
		const client = await makeClientKeys();
		const captured: Array<Captured> = [];
		// One layer value, used twice, so Layer memoization gives the worker
		// fibers the same database and services the requests run against
		const app = Layer.mergeAll(
			makeScriptRunnerLayer(),
			capturingTransport(captured),
		);
		const runtime = ManagedRuntime.make(
			Layer.mergeAll(app, PushWorkerLayer.pipe(Layer.provide(app))),
		);
		const read = async (index: number): Promise<string> => {
			const message = captured[index];
			if (message === undefined) {
				throw new Error(`no push message at index ${index}`);
			}
			return await decryptPushBody(
				message.body,
				client.pair.privateKey,
				client.raw,
				client.authSecret,
			);
		};

		try {
			// --- the client discovers the topic and subscribes, over HTTP ---
			const topics = await runtime.runPromise(
				Effect.gen(function* () {
					yield* provisionAlice();
					const propfind = yield* request("PROPFIND", CALENDAR, {
						body: PROPFIND_TOPIC,
						contentType: "application/xml",
					});
					const calendarTopic =
						TOPIC_RE.exec(yield* Effect.promise(() => propfind.text()))?.[1] ??
						"";

					const homePropfind = yield* request("PROPFIND", CAL_HOME, {
						body: PROPFIND_TOPIC,
						contentType: "application/xml",
					});
					const homeTopic =
						TOPIC_RE.exec(
							yield* Effect.promise(() => homePropfind.text()),
						)?.[1] ?? "";

					const registered = yield* request("POST", CALENDAR, {
						body: registerBody(client, "calendar"),
						contentType: 'application/xml; charset="utf-8"',
					});
					expect(registered.status).toBe(204);

					const homeRegistered = yield* request("POST", CAL_HOME, {
						body: registerBody(client, "home"),
						contentType: 'application/xml; charset="utf-8"',
					});
					expect(homeRegistered.status).toBe(204);

					return { calendarTopic, homeTopic };
				}).pipe(Effect.orDie),
			);

			expect(topics.calendarTopic).not.toBe("");
			expect(topics.homeTopic).not.toBe("");
			expect(topics.calendarTopic).not.toBe(topics.homeTopic);
			await settle(captured);

			// --- a PUT: content update on the calendar ---
			await runtime.runPromise(
				request("PUT", `${CALENDAR}first.ics`, {
					body: EVENT_ICS("first@test", "First"),
					contentType: "text/calendar; charset=utf-8",
				}).pipe(Effect.orDie),
			);
			await waitForMessages(captured, 1);
			const afterPut = await read(0);
			expect(afterPut).toContain(`<P:topic>${topics.calendarTopic}</P:topic>`);
			expect(afterPut).toContain("<P:content-update>");
			expect(afterPut).toContain("urn:ietf:params:xml:ns:sync:");
			expect(afterPut).not.toContain("property-update");

			// --- a PROPPATCH: property update on the same calendar ---
			await runtime.runPromise(
				request("PROPPATCH", CALENDAR, {
					body: SET_DISPLAYNAME,
					contentType: "application/xml",
				}).pipe(Effect.orDie),
			);
			await waitForMessages(captured, 2);
			const afterProppatch = await read(1);
			expect(afterProppatch).toContain(
				`<P:topic>${topics.calendarTopic}</P:topic>`,
			);
			expect(afterProppatch).toContain("<P:property-update/>");
			expect(afterProppatch).not.toContain("content-update");

			// --- a DELETE: another content update ---
			await runtime.runPromise(
				request("DELETE", `${CALENDAR}first.ics`).pipe(Effect.orDie),
			);
			await waitForMessages(captured, 3);
			expect(await read(2)).toContain("<P:content-update>");

			// --- MKCALENDAR: a content update on the *home*, not the calendar ---
			await runtime.runPromise(
				request("MKCALENDAR", "/dav/principals/alice/cal/second/", {
					body: MKCALENDAR,
					contentType: "application/xml",
				}).pipe(Effect.orDie),
			);
			await waitForMessages(captured, 4);
			const afterMkcalendar = await read(3);
			expect(afterMkcalendar).toContain(
				`<P:topic>${topics.homeTopic}</P:topic>`,
			);
			expect(afterMkcalendar).toContain("<P:content-update/>");

			// Every message went to the endpoint registered for that resource
			expect(captured[3]?.endpoint.href).toBe("https://up.example.net/home");
			for (const index of [0, 1, 2]) {
				expect(captured[index]?.endpoint.href).toBe(
					"https://up.example.net/calendar",
				);
			}
		} finally {
			await runtime.dispose();
		}
	});

	it("collapses a bulk import into a single notification", async () => {
		// Section 4.3: 500 changes in one transaction must not become 500 push
		// messages. Postgres dedups the identical NOTIFY within the transaction,
		// and the claim merges the rows per resource, so a client sees one
		// message carrying the final sync token.
		const eventCount = 500;
		const client = await makeClientKeys();
		const captured: Array<Captured> = [];
		const app = Layer.mergeAll(
			makeScriptRunnerLayer(),
			capturingTransport(captured),
		);
		const runtime = ManagedRuntime.make(
			Layer.mergeAll(app, PushWorkerLayer.pipe(Layer.provide(app))),
		);
		try {
			const calendarId = await runtime.runPromise(
				Effect.gen(function* () {
					const collectionId = yield* provisionAlice();
					yield* request("POST", CALENDAR, {
						body: registerBody(client, "bulk"),
						contentType: 'application/xml; charset="utf-8"',
					});
					return collectionId;
				}).pipe(Effect.orDie),
			);
			await settle(captured);

			const bulk = [
				"BEGIN:VCALENDAR",
				"VERSION:2.0",
				"PRODID:-//test//EN",
				...Array.from({ length: eventCount }, (_, i) =>
					[
						"BEGIN:VEVENT",
						`UID:bulk-${i}@test`,
						"DTSTAMP:20260101T000000Z",
						"DTSTART:20260601T120000Z",
						"DTEND:20260601T130000Z",
						`SUMMARY:Bulk ${i}`,
						"END:VEVENT",
					].join("\r\n"),
				),
				"END:VCALENDAR",
			].join("\r\n");

			await runtime.runPromise(
				importIcs(calendarId, bulk, "skip").pipe(Effect.orDie),
			);
			await waitForMessages(captured, 1);
			await settleWithoutClearing(captured);

			expect(captured).toHaveLength(1);
			const message = captured[0];
			if (message === undefined) {
				throw new Error("no push message");
			}
			const decrypted = await decryptPushBody(
				message.body,
				client.pair.privateKey,
				client.raw,
				client.authSecret,
			);
			expect(decrypted).toContain("<P:content-update>");
			// The token is the one after the last of the 500 writes
			const token = SYNC_TOKEN_RE.exec(decrypted)?.[1] ?? "0";
			expect(Number(token)).toBeGreaterThanOrEqual(eventCount);
		} finally {
			await runtime.dispose();
		}
	});
});
