// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { eq, sql } from "drizzle-orm";
import { Effect, ManagedRuntime, Option } from "effect";
import { describe, expect, it } from "vitest";
import { randomBase64Url } from "#src/data/base64url.ts";
import { davCollection } from "#src/db/drizzle/schema/dav.ts";
import { pushOutbox } from "#src/db/drizzle/schema/push.ts";
import { runDbQuery, runDbRaw } from "#src/db/query.ts";
import { withTransaction } from "#src/db/transaction.ts";
import { CollectionId, PrincipalId, UserId } from "#src/domain/ids.ts";
import { Authenticated } from "#src/domain/types/dav.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email } from "#src/domain/types/strings.ts";
import { type HttpRequestContext, newRequestId } from "#src/http/context.ts";
import { withPushSuppression } from "#src/http/dav/push-dont-notify.ts";
import { normalizeClarkNames } from "#src/http/dav/xml/clark.ts";
import { parseXml } from "#src/http/dav/xml/parser.ts";
import { AclRepository } from "#src/services/acl/repository.ts";
import { importIcs } from "#src/services/cal-edit/import-ics.ts";
import { CollectionService } from "#src/services/collection/index.ts";
import { PrincipalService } from "#src/services/principal/index.ts";
import { ProvisioningService } from "#src/services/provisioning/index.ts";
import { parsePushResourceUrl } from "#src/services/push/push-resource-url.ts";
import {
	parsePushRegister,
	pushRegisterElement,
} from "#src/services/push/register.ts";
import { PushRepository } from "#src/services/push/repository.ts";
import { PushService } from "#src/services/push/service.ts";
import { makeScriptRunnerLayer } from "#src/testing/script-runner/layer.ts";

const ICS = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//test//EN
BEGIN:VEVENT
UID:trigger@test
DTSTAMP:20260101T000000Z
DTSTART:20260601T120000Z
DTEND:20260601T130000Z
SUMMARY:Trigger
END:VEVENT
END:VCALENDAR
`;

const SUPPRESSED_REGISTRATION_ID = "00000000-0000-7000-8000-000000000001";

const REGISTER_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<push-register xmlns="https://bitfire.at/webdav-push" xmlns:D="DAV:">
  <subscription>
    <web-push-subscription>
      <push-resource>https://up.example.net/dont-notify</push-resource>
      <content-encoding>aes128gcm</content-encoding>
      <subscription-public-key type="p256dh">BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4</subscription-public-key>
      <auth-secret>BTBZMqHH6r4Tts7J_aSIgg</auth-secret>
    </web-push-subscription>
  </subscription>
  <trigger><content-update><D:depth>1</D:depth></content-update></trigger>
</push-register>`;

interface OutboxRow {
	readonly resourceType: string;
	readonly resourceId: string;
	readonly kind: string;
	readonly syncToken: number | null;
	readonly suppressRegistrationIds: ReadonlyArray<string> | null;
}

const drainOutbox = Effect.fn("push.test.drainOutbox")(function* () {
	const rows = yield* runDbQuery((db) => db.select().from(pushOutbox));
	yield* runDbQuery((db) => db.delete(pushOutbox));
	return rows as ReadonlyArray<OutboxRow>;
});

// Runs a write with Push-Dont-Notify set for the transaction, the way the DAV
// edge does it: set_config is LOCAL, so it is scoped to the surrounding
// transaction and safe on a pooled connection.
const importSuppressed = Effect.fn("push.test.importSuppressed")(function* (
	calendarId: CollectionId,
	headerValue: string,
) {
	yield* runDbRaw("set_push_dont_notify", (db) =>
		db.execute(
			sql`select set_config('shuriken.push_dont_notify', ${headerValue}, true)`,
		),
	);
	yield* importIcs(calendarId, ICS, "skip").pipe(Effect.orDie);
});

const setup = Effect.fn("push.test.setup")(function* () {
	const prov = yield* ProvisioningService;
	const alice = yield* prov
		.provisionUser({
			email: Email("alice@example.com"),
			name: "Alice",
			slug: Slug("alice"),
		})
		.pipe(Effect.orDie);
	return {
		calendarId: CollectionId(alice.calendar.id),
		principalId: PrincipalId(alice.user.principal.id),
	};
});

/** A request context carrying the header, as the DAV router would build one */
const contextWith = (
	headerValue: string,
	principalId: PrincipalId,
): HttpRequestContext => ({
	requestId: newRequestId(),
	method: "PUT",
	url: new URL("http://localhost/dav/principals/alice/cal/primary/x.ics"),
	headers: new Headers({ "Push-Dont-Notify": headerValue }),
	auth: new Authenticated({
		principal: {
			principalId,
			userId: UserId(principalId),
			displayName: Option.none(),
		},
	}),
	clientIp: Option.none(),
	caldavTimezones: null,
	davRoot: "http://localhost/dav",
});

describe("push triggers", () => {
	it("enqueues a content update carrying the new sync token on an instance write", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const rows = await runtime.runPromise(
				Effect.gen(function* () {
					const { calendarId } = yield* setup();
					yield* drainOutbox();
					yield* importIcs(calendarId, ICS, "skip").pipe(Effect.orDie);
					const [calendar] = yield* runDbQuery((db) =>
						db
							.select({ synctoken: davCollection.synctoken })
							.from(davCollection)
							.where(eq(davCollection.id, calendarId)),
					);
					return {
						rows: yield* drainOutbox(),
						calendarId,
						synctoken: calendar?.synctoken,
					};
				}).pipe(Effect.orDie),
			);
			const content = rows.rows.filter((r) => r.kind === "content");
			expect(content).toHaveLength(1);
			expect(content[0]?.resourceType).toBe("collection");
			expect(content[0]?.resourceId).toBe(rows.calendarId);
			expect(content[0]?.syncToken).toBe(rows.synctoken);
		} finally {
			await runtime.dispose();
		}
	});

	it("enqueues a home content update when a collection is created", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const { principalId } = yield* setup();
					return { rows: yield* drainOutbox(), principalId };
				}).pipe(Effect.orDie),
			);
			const home = result.rows.filter((r) => r.resourceType === "home-cal");
			expect(home.length).toBeGreaterThan(0);
			expect(home[0]?.kind).toBe("content");
			expect(home[0]?.resourceId).toBe(result.principalId);
		} finally {
			await runtime.dispose();
		}
	});

	it("enqueues a property update on PROPPATCH-shaped writes but not on content writes", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const rows = await runtime.runPromise(
				Effect.gen(function* () {
					const { calendarId } = yield* setup();
					yield* drainOutbox();
					const coll = yield* CollectionService;
					yield* coll
						.updateProperties(calendarId, {
							clientProperties: {},
							displayName: "Renamed",
						})
						.pipe(Effect.orDie);
					return yield* drainOutbox();
				}).pipe(Effect.orDie),
			);
			expect(rows.map((r) => r.kind)).toEqual(["property"]);
			expect(rows[0]?.resourceType).toBe("collection");
		} finally {
			await runtime.dispose();
		}
	});

	it("suppresses every notification when Push-Dont-Notify is the asterisk form", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const rows = await runtime.runPromise(
				Effect.gen(function* () {
					const { calendarId } = yield* setup();
					yield* drainOutbox();
					yield* withTransaction(importSuppressed(calendarId, "*"));
					return yield* drainOutbox();
				}).pipe(Effect.orDie),
			);
			expect(rows).toEqual([]);
		} finally {
			await runtime.dispose();
		}
	});

	it("carries a Push-Dont-Notify header through to the outbox row", async () => {
		// The whole chain: header text, ownership filter, transaction GUC, and
		// the trigger copying it onto the row the worker will filter on
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const { calendarId, principalId } = yield* setup();
					const push = yield* PushService;
					const registration = yield* push
						.register(
							{
								kind: "collection",
								id: calendarId,
								collectionType: "calendar",
							},
							principalId,
							yield* parsePushRegister(
								Option.getOrThrow(
									pushRegisterElement(
										normalizeClarkNames(
											yield* parseXml(REGISTER_BODY).pipe(Effect.orDie),
										),
									),
								),
							),
						)
						.pipe(Effect.orDie);
					yield* drainOutbox();
					yield* withPushSuppression(
						contextWith(
							`"http://localhost/dav/push-subscriptions/${registration.subscription.id}"`,
							principalId,
						),
						importIcs(calendarId, ICS, "skip").pipe(Effect.orDie),
					);
					return {
						rows: yield* drainOutbox(),
						registrationId: registration.subscription.id,
					};
				}).pipe(Effect.orDie),
			);
			const content = result.rows.filter((r) => r.kind === "content");
			expect(content.length).toBeGreaterThan(0);
			expect(content[0]?.suppressRegistrationIds).toEqual([
				result.registrationId,
			]);
		} finally {
			await runtime.dispose();
		}
	});

	it("records named registration ids for later filtering", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const rows = await runtime.runPromise(
				Effect.gen(function* () {
					const { calendarId } = yield* setup();
					yield* drainOutbox();
					yield* withTransaction(
						importSuppressed(calendarId, SUPPRESSED_REGISTRATION_ID),
					);
					return yield* drainOutbox();
				}).pipe(Effect.orDie),
			);
			expect(rows.length).toBeGreaterThan(0);
			expect(rows[0]?.suppressRegistrationIds).toEqual([
				SUPPRESSED_REGISTRATION_ID,
			]);
		} finally {
			await runtime.dispose();
		}
	});

	it("enqueues a property update when an ACL changes", async () => {
		// Draft section 5 lists access permissions among the properties a
		// client subscribes to, and dav_acl addresses its target polymorphically
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const { calendarId, principalId } = yield* setup();
					yield* drainOutbox();
					const acl = yield* AclRepository;
					yield* acl
						.grantAce({
							resourceType: "collection",
							resourceId: calendarId,
							principalType: "principal",
							principalId,
							privilege: "DAV:read",
							grantDeny: "grant",
							protected: false,
							ordinal: 0,
						})
						.pipe(Effect.orDie);
					return { rows: yield* drainOutbox(), calendarId };
				}).pipe(Effect.orDie),
			);
			expect(result.rows).toHaveLength(1);
			expect(result.rows[0]?.kind).toBe("property");
			expect(result.rows[0]?.resourceType).toBe("collection");
			expect(result.rows[0]?.resourceId).toBe(result.calendarId);
		} finally {
			await runtime.dispose();
		}
	});

	it("enqueues a property update when a principal is renamed", async () => {
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const { principalId } = yield* setup();
					yield* drainOutbox();
					const principals = yield* PrincipalService;
					yield* principals
						.updateProperties(principalId, {
							clientProperties: {},
							displayName: "Alice Renamed",
						})
						.pipe(Effect.orDie);
					return { rows: yield* drainOutbox(), principalId };
				}).pipe(Effect.orDie),
			);
			expect(result.rows).toHaveLength(1);
			expect(result.rows[0]?.kind).toBe("property");
			expect(result.rows[0]?.resourceType).toBe("principal");
			expect(result.rows[0]?.resourceId).toBe(result.principalId);
		} finally {
			await runtime.dispose();
		}
	});

	it("tells the home when a collection is removed, and drops its subscriptions", async () => {
		// resource_id is polymorphic, so nothing cascades: the trigger has to
		// clean up subscriptions registered against the collection itself
		const runtime = ManagedRuntime.make(makeScriptRunnerLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const { calendarId, principalId } = yield* setup();
					const repo = yield* PushRepository;
					yield* repo
						.upsertSubscription({
							resource: {
								resourceType: "collection",
								resourceId: calendarId,
							},
							ownerPrincipalId: principalId,
							pushResource: Option.getOrThrow(
								parsePushResourceUrl("https://up.example.net/doomed"),
							),
							contentEncoding: "aes128gcm",
							p256dh: randomBase64Url(65),
							authSecret: randomBase64Url(16),
							contentDepth: Option.some(1),
							propertyDepth: Option.none(),
							propertyProps: Option.none(),
							expiresAt: Temporal.Now.instant().add({ hours: 24 }),
						})
						.pipe(Effect.orDie);
					yield* drainOutbox();

					const collections = yield* CollectionService;
					yield* collections.hardDelete(calendarId).pipe(Effect.orDie);

					const survivors = yield* repo
						.listSubscriptionsForResource(
							{ resourceType: "collection", resourceId: calendarId },
							Temporal.Now.instant(),
						)
						.pipe(Effect.orDie);
					return { rows: yield* drainOutbox(), survivors, principalId };
				}).pipe(Effect.orDie),
			);
			const home = result.rows.filter((r) => r.resourceType === "home-cal");
			expect(home.length).toBeGreaterThan(0);
			expect(home[0]?.kind).toBe("content");
			expect(home[0]?.resourceId).toBe(result.principalId);
			// The subscription went with the collection it pointed at
			expect(result.survivors).toHaveLength(0);
		} finally {
			await runtime.dispose();
		}
	});
});
