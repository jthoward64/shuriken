// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Parsing and negotiating a `push-register` body (draft section 3.1).
//
// Registration is deliberately forgiving about triggers and strict about the
// subscription. Section 3.1 makes the point: WebDAV-Push is "a helpful tool to
// speed up things rather than a strict query processor", so a trigger the
// resource cannot serve is downgraded or dropped rather than rejected. A
// subscription the server cannot encrypt for, on the other hand, is useless
// and is refused outright.
// ---------------------------------------------------------------------------

import { Data, Effect, Option } from "effect";
import { fromBase64Url } from "#src/data/base64url.ts";
import { parseHttpDate } from "#src/data/http-date.ts";
import type { ClarkName } from "#src/data/ir.ts";
import { PUSH_CONTENT_ENCODING } from "#src/db/drizzle/schema/push.ts";
import type { PushPrecondition } from "#src/domain/errors.ts";
import { traced } from "#src/observability/traced.ts";
import {
	PUSH_AUTH_SECRET,
	PUSH_CONTENT_ENCODING_EL,
	PUSH_CONTENT_UPDATE,
	PUSH_EXPIRES,
	PUSH_PROPERTY_UPDATE,
	PUSH_REGISTER,
	PUSH_RESOURCE,
	PUSH_SUBSCRIPTION,
	PUSH_SUBSCRIPTION_PUBLIC_KEY,
	PUSH_TRIGGER,
	PUSH_WEB_PUSH_SUBSCRIPTION,
} from "#src/services/push/ns.ts";
import {
	type PushResourceUrl,
	parsePushResourceUrl,
} from "#src/services/push/push-resource-url.ts";
import {
	capabilitiesFor,
	negotiateDepth,
	type PushDepth,
	type PushResource,
} from "#src/services/push/resource.ts";
import {
	AUTH_SECRET_BYTES,
	P256_PUBLIC_KEY_BYTES,
} from "#src/services/push/webpush/keys.ts";

const DAV_NS = "DAV:";
const DEPTH: ClarkName = `{${DAV_NS}}depth`;
const PROP: ClarkName = `{${DAV_NS}}prop`;
const TEXT_KEY = "#text";

/**
 * A registration the server will not accept, carrying the precondition
 * element the 403 response must name (draft section 3.1.3).
 */
export class PushRegisterRejected extends Data.TaggedError(
	"PushRegisterRejected",
)<{
	readonly precondition: PushPrecondition;
	readonly detail: string;
}> {}

export interface ParsedRegistration {
	readonly pushResource: PushResourceUrl;
	readonly contentEncoding: string;
	readonly p256dh: string;
	readonly authSecret: string;
	readonly contentDepth: Option.Option<PushDepth>;
	readonly propertyDepth: Option.Option<PushDepth>;
	readonly propertyProps: Option.Option<ReadonlyArray<string>>;
	readonly requestedExpiry: Option.Option<Temporal.Instant>;
}

// ---------------------------------------------------------------------------
// Tree accessors
//
// The body arrives as fast-xml-parser output normalized to Clark keys, so
// every node is `unknown` and has to be narrowed. A repeated element becomes
// an array, of which the first occurrence wins.
// ---------------------------------------------------------------------------

const asRecord = (node: unknown): Option.Option<Record<string, unknown>> =>
	typeof node === "object" && node !== null && !Array.isArray(node)
		? Option.some(node as Record<string, unknown>)
		: Option.none();

const child = (node: unknown, key: string): Option.Option<unknown> =>
	Option.flatMap(asRecord(node), (record) => {
		const value = record[key];
		if (value === undefined) {
			return Option.none();
		}
		return Array.isArray(value)
			? Option.fromNullishOr(value[0] as unknown)
			: Option.some(value);
	});

/** The text content of an element, whether or not it carries attributes */
const text = (node: unknown): Option.Option<string> => {
	if (typeof node === "string") {
		return Option.some(node.trim());
	}
	return Option.flatMap(asRecord(node), (record) => {
		const value = record[TEXT_KEY];
		return typeof value === "string"
			? Option.some(value.trim())
			: Option.none();
	});
};

const childText = (node: unknown, key: string): Option.Option<string> =>
	Option.flatMap(child(node, key), text);

const DEPTH_VALUES: Record<string, PushDepth> = {
	"0": 0,
	"1": 1,
	infinity: -1,
};

/** Reads a {DAV:}depth, defaulting to infinity when the element is absent */
const readDepth = (trigger: unknown): PushDepth =>
	Option.match(childText(trigger, DEPTH), {
		// The draft requires the element, but a trigger with no depth is still a
		// clear request to be notified; asking for the most and being downgraded
		// is closer to the client's intent than silently picking the least.
		onNone: () => -1 as PushDepth,
		onSome: (value) => DEPTH_VALUES[value.toLowerCase()] ?? (-1 as PushDepth),
	});

const readPropertyProps = (
	trigger: unknown,
): Option.Option<ReadonlyArray<string>> =>
	Option.flatMap(child(trigger, PROP), (prop) =>
		Option.map(asRecord(prop), (record) =>
			Object.keys(record).filter((key) => key.startsWith("{")),
		),
	);

/**
 * The `push-register` element of a Clark-normalized request body, absent when
 * the body is something else. Lets the POST handler recognise a WebDAV-Push
 * request without reaching into the parsed tree itself.
 */
export const pushRegisterElement = (body: unknown): Option.Option<unknown> =>
	child(body, PUSH_REGISTER);

const rejectSubscription = (
	detail: string,
): Effect.Effect<never, PushRegisterRejected> =>
	Effect.fail(
		new PushRegisterRejected({
			precondition: "PUSH:invalid-subscription",
			detail,
		}),
	);

/** Validates a base64url key of an exact length without importing it yet */
const readKey = (
	node: unknown,
	key: string,
	expectedBytes: number,
	label: string,
): Effect.Effect<string, PushRegisterRejected> =>
	Option.match(childText(node, key), {
		onNone: () => rejectSubscription(`missing ${label}`),
		onSome: (value) =>
			Option.match(fromBase64Url(value), {
				onNone: () => rejectSubscription(`${label} is not base64url`),
				onSome: (bytes) =>
					bytes.length === expectedBytes
						? Effect.succeed(value)
						: rejectSubscription(
								`${label} must be ${expectedBytes} bytes, got ${bytes.length}`,
							),
			}),
	});

/**
 * Reads the `push-register` element of an already-parsed, Clark-normalized
 * body. Triggers are read as requested here; `negotiateRegistration` is what
 * reconciles them with the resource.
 */
export const parsePushRegister = traced("push.parseRegister")(function* (
	pushRegister: unknown,
) {
	const webPush = Option.flatMap(
		child(pushRegister, PUSH_SUBSCRIPTION),
		(subscription) => child(subscription, PUSH_WEB_PUSH_SUBSCRIPTION),
	);
	if (Option.isNone(webPush)) {
		// Section 3.1: the subscription element must carry exactly one transport,
		// and web-push is the only one this server implements
		return yield* rejectSubscription("no web-push-subscription element");
	}

	const endpoint = Option.flatMap(
		childText(webPush.value, PUSH_RESOURCE),
		parsePushResourceUrl,
	);
	if (Option.isNone(endpoint)) {
		return yield* rejectSubscription("push-resource is not an https URL");
	}

	const contentEncoding = Option.getOrElse(
		childText(webPush.value, PUSH_CONTENT_ENCODING_EL),
		() => PUSH_CONTENT_ENCODING,
	);
	if (contentEncoding !== PUSH_CONTENT_ENCODING) {
		// Section 6.3 makes message encryption mandatory and aes128gcm the only
		// defined coding, so an unknown one cannot be delivered
		return yield* rejectSubscription(
			`unsupported content-encoding ${contentEncoding}`,
		);
	}

	const p256dh = yield* readKey(
		webPush.value,
		PUSH_SUBSCRIPTION_PUBLIC_KEY,
		P256_PUBLIC_KEY_BYTES,
		"subscription-public-key",
	);
	const authSecret = yield* readKey(
		webPush.value,
		PUSH_AUTH_SECRET,
		AUTH_SECRET_BYTES,
		"auth-secret",
	);

	const trigger = child(pushRegister, PUSH_TRIGGER);
	const contentTrigger = Option.flatMap(trigger, (t) =>
		child(t, PUSH_CONTENT_UPDATE),
	);
	const propertyTrigger = Option.flatMap(trigger, (t) =>
		child(t, PUSH_PROPERTY_UPDATE),
	);

	return {
		pushResource: endpoint.value,
		contentEncoding,
		p256dh,
		authSecret,
		contentDepth: Option.map(contentTrigger, readDepth),
		propertyDepth: Option.map(propertyTrigger, readDepth),
		propertyProps: Option.flatMap(propertyTrigger, readPropertyProps),
		requestedExpiry: Option.flatMap(
			childText(pushRegister, PUSH_EXPIRES),
			parseHttpDate,
		),
	} satisfies ParsedRegistration;
});

export interface NegotiatedTriggers {
	readonly contentDepth: Option.Option<PushDepth>;
	readonly propertyDepth: Option.Option<PushDepth>;
}

/**
 * Reconciles the requested triggers with what the resource supports. Fails
 * with `no-supported-trigger` when nothing survives, which section 3.1.3
 * Example 3 spells out: a property-update-only request against a resource
 * with no property-update support is a 403, not an empty registration.
 */
export const negotiateRegistration = (
	requested: NegotiatedTriggers,
	resource: PushResource,
): Effect.Effect<NegotiatedTriggers, PushRegisterRejected> => {
	const capabilities = capabilitiesFor(resource);
	const negotiated = {
		contentDepth: negotiateDepth(
			requested.contentDepth,
			capabilities.contentDepth,
		),
		propertyDepth: negotiateDepth(
			requested.propertyDepth,
			capabilities.propertyDepth,
		),
	};
	return Option.isNone(negotiated.contentDepth) &&
		Option.isNone(negotiated.propertyDepth)
		? Effect.fail(
				new PushRegisterRejected({
					precondition: "PUSH:no-supported-trigger",
					detail: "no requested trigger is supported for this resource",
				}),
			)
		: Effect.succeed(negotiated);
};
