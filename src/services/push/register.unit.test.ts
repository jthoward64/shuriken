// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";
import { CollectionId, PrincipalId } from "#src/domain/ids.ts";
import { normalizeClarkNames } from "#src/http/dav/xml/clark.ts";
import { parseXml } from "#src/http/dav/xml/parser.ts";
import type { PushResource } from "#src/services/push/resource.ts";
import {
	type NegotiatedTriggers,
	negotiateRegistration,
	type ParsedRegistration,
	type PushRegisterRejected,
	parsePushRegister,
	pushRegisterElement,
} from "./register.ts";

// The registration body from draft section 3.1.3, Example 1, verbatim
const DRAFT_EXAMPLE = `<?xml version="1.0" encoding="utf-8" ?>
<push-register xmlns="https://bitfire.at/webdav-push" xmlns:D="DAV:">
  <subscription>
    <web-push-subscription>
      <push-resource>https://up.example.net/yohd4yai5Phiz1wi</push-resource>
      <content-encoding>aes128gcm</content-encoding>
      <subscription-public-key type="p256dh">BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4</subscription-public-key>
      <auth-secret>BTBZMqHH6r4Tts7J_aSIgg</auth-secret>
    </web-push-subscription>
  </subscription>
  <trigger>
    <content-update>
      <D:depth>infinity</D:depth>
    </content-update>
    <property-update>
      <D:depth>0</D:depth>
      <D:prop>
        <D:displayname/>
        <D:owner/>
      </D:prop>
    </property-update>
  </trigger>
  <expires>Wed, 20 Dec 2023 10:03:31 GMT</expires>
</push-register>`;

const CALENDAR: PushResource = {
	kind: "collection",
	id: CollectionId("00000000-0000-7000-8000-000000000001"),
	collectionType: "calendar",
};
const CAL_HOME: PushResource = {
	kind: "home",
	id: PrincipalId("00000000-0000-7000-8000-000000000002"),
	namespace: "cal",
};

/** The `push-register` element of a body, as the DAV edge hands it over */
const registerElement = (xml: string): unknown =>
	Effect.runSync(
		parseXml(xml).pipe(
			Effect.orDie,
			Effect.map(normalizeClarkNames),
			Effect.map(pushRegisterElement),
			Effect.map(Option.getOrUndefined),
		),
	);

const parse = (xml: string): ParsedRegistration =>
	Effect.runSync(parsePushRegister(registerElement(xml)).pipe(Effect.orDie));

/** The precondition element a rejected registration names */
const reject = (xml: string): string =>
	Effect.runSync(
		parsePushRegister(registerElement(xml)).pipe(
			Effect.flip,
			Effect.map((e) => e.precondition),
			Effect.orDie,
		),
	);

const withSubscription = (body: string): string =>
	`<push-register xmlns="https://bitfire.at/webdav-push" xmlns:D="DAV:">${body}</push-register>`;

const VALID_SUBSCRIPTION = `<subscription><web-push-subscription>
  <push-resource>https://up.example.net/a</push-resource>
  <subscription-public-key type="p256dh">BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4</subscription-public-key>
  <auth-secret>BTBZMqHH6r4Tts7J_aSIgg</auth-secret>
</web-push-subscription></subscription>`;

describe("parsePushRegister", () => {
	it("reads the draft's own registration example", () => {
		const parsed = parse(DRAFT_EXAMPLE);
		expect(parsed.pushResource).toBe("https://up.example.net/yohd4yai5Phiz1wi");
		expect(parsed.contentEncoding).toBe("aes128gcm");
		expect(parsed.authSecret).toBe("BTBZMqHH6r4Tts7J_aSIgg");
		expect(parsed.contentDepth).toEqual(Option.some(-1));
		expect(parsed.propertyDepth).toEqual(Option.some(0));
		expect(Option.getOrNull(parsed.propertyProps)).toEqual([
			"{DAV:}displayname",
			"{DAV:}owner",
		]);
		expect(Option.getOrNull(parsed.requestedExpiry)?.toString()).toBe(
			"2023-12-20T10:03:31Z",
		);
	});

	it("reads the key out of an element that also carries a type attribute", () => {
		// The keys are the one place the draft puts text beside an attribute
		expect(parse(DRAFT_EXAMPLE).p256dh).toBe(
			"BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
		);
	});

	it("defaults a triggerless depth to infinity, to be downgraded later", () => {
		const parsed = parse(
			withSubscription(
				`${VALID_SUBSCRIPTION}<trigger><content-update/></trigger>`,
			),
		);
		expect(parsed.contentDepth).toEqual(Option.some(-1));
	});

	it("leaves an unrequested trigger absent", () => {
		const parsed = parse(
			withSubscription(
				`${VALID_SUBSCRIPTION}<trigger><content-update><D:depth>1</D:depth></content-update></trigger>`,
			),
		);
		expect(parsed.contentDepth).toEqual(Option.some(1));
		expect(parsed.propertyDepth).toEqual(Option.none());
	});

	it("rejects a body with no web-push subscription", () => {
		expect(
			reject(
				withSubscription("<subscription/><trigger><content-update/></trigger>"),
			),
		).toBe("PUSH:invalid-subscription");
	});

	it("rejects a push resource that is not https", () => {
		expect(
			reject(
				withSubscription(
					"<subscription><web-push-subscription><push-resource>http://up.example.net/a</push-resource></web-push-subscription></subscription>",
				),
			),
		).toBe("PUSH:invalid-subscription");
	});

	it("rejects an unsupported content encoding", () => {
		expect(
			reject(
				withSubscription(
					VALID_SUBSCRIPTION.replace(
						"<push-resource>",
						"<content-encoding>aesgcm</content-encoding><push-resource>",
					),
				),
			),
		).toBe("PUSH:invalid-subscription");
	});

	it("rejects keys of the wrong length", () => {
		expect(
			reject(
				withSubscription(
					VALID_SUBSCRIPTION.replace("BTBZMqHH6r4Tts7J_aSIgg", "c2hvcnQ"),
				),
			),
		).toBe("PUSH:invalid-subscription");
	});
});

describe("negotiateRegistration", () => {
	it("downgrades infinity to depth 1 on a calendar (draft example 2)", () => {
		// biome-ignore lint/plugin: an explicitly typed result constant, which the rule permits but does not recognise
		const result: NegotiatedTriggers = Effect.runSync(
			negotiateRegistration(
				{ contentDepth: Option.some(-1), propertyDepth: Option.some(1) },
				CALENDAR,
			).pipe(Effect.orDie),
		);
		expect(result.contentDepth).toEqual(Option.some(1));
		expect(result.propertyDepth).toEqual(Option.some(0));
	});

	it("drops property updates on a home and keeps content updates", () => {
		// biome-ignore lint/plugin: an explicitly typed result constant, which the rule permits but does not recognise
		const result: NegotiatedTriggers = Effect.runSync(
			negotiateRegistration(
				{ contentDepth: Option.some(1), propertyDepth: Option.some(0) },
				CAL_HOME,
			).pipe(Effect.orDie),
		);
		expect(result.contentDepth).toEqual(Option.some(1));
		expect(result.propertyDepth).toEqual(Option.none());
	});

	it("rejects when every requested trigger is unsupported (draft example 3)", () => {
		// biome-ignore lint/plugin: an explicitly typed result constant, which the rule permits but does not recognise
		const failure: PushRegisterRejected = Effect.runSync(
			negotiateRegistration(
				{ contentDepth: Option.none(), propertyDepth: Option.some(0) },
				CAL_HOME,
			).pipe(Effect.flip, Effect.orDie),
		);
		expect(failure.precondition).toBe("PUSH:no-supported-trigger");
	});
});
