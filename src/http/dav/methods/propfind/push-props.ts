// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// The WebDAV-Push properties (draft section 2.1).
//
// A server that supports WebDAV-Push MUST provide `transports`, `topic` and
// `supported-triggers` for every push-capable resource, and MUST NOT provide
// `topic` or `supported-triggers` for one that is not. Object resources are
// not push-capable here, so they never reach this module.
//
// The three are emitted for an explicit `prop` request that names one, for
// `propname` discovery, and for `allprop` only when an `<include>` asks -
// the same treatment `calendar-data` gets, and for the same reason: the VAPID
// key would otherwise ride along on every allprop response of every resource.
// ---------------------------------------------------------------------------

import { Effect, Option } from "effect";
import { type ClarkName, cn } from "#src/data/ir.ts";
import { PUSH_DEPTH_INFINITY } from "#src/db/drizzle/schema/push.ts";
import { davError } from "#src/domain/errors.ts";
import type { PropfindKind } from "#src/http/dav/methods/instance-props.ts";
import { HTTP_INTERNAL_SERVER_ERROR } from "#src/http/status.ts";
import { traced } from "#src/observability/traced.ts";
import {
	PUSH_CONTENT_UPDATE,
	PUSH_PROPERTY_UPDATE,
	PUSH_SUPPORTED_TRIGGERS,
	PUSH_TOPIC,
	PUSH_TRANSPORTS,
	PUSH_VAPID_PUBLIC_KEY,
	PUSH_WEB_PUSH,
	VAPID_KEY_TYPE,
} from "#src/services/push/ns.ts";
import type { PushDepth, PushResource } from "#src/services/push/resource.ts";
import { PushService } from "#src/services/push/service.ts";
import { DAV_NS } from "./ns.ts";

const DAV_DEPTH = cn(DAV_NS, "depth");

const PUSH_PROPERTY_NAMES: ReadonlyArray<ClarkName> = [
	PUSH_TRANSPORTS,
	PUSH_TOPIC,
	PUSH_SUPPORTED_TRIGGERS,
];

/** `{DAV:}depth` as it goes on the wire */
const depthValue = (depth: PushDepth): string =>
	depth === PUSH_DEPTH_INFINITY ? "infinity" : String(depth);

const isRequested = (request: PropfindKind): boolean => {
	if (request.type === "propname") {
		return true;
	}
	if (request.type === "prop") {
		return PUSH_PROPERTY_NAMES.some((name) => request.names.has(name));
	}
	return PUSH_PROPERTY_NAMES.some((name) => request.extra?.has(name) ?? false);
};

/**
 * Adds the push properties to a resource's property map, in place, when the
 * request asks for them. A no-op otherwise, so no topic is derived and no
 * VAPID key is serialized for the majority of requests that never look.
 */
export const addPushProps = traced("dav.propfind.pushProps")(function* (
	props: Record<ClarkName, unknown>,
	resource: PushResource,
	request: PropfindKind,
) {
	if (!isRequested(request)) {
		return;
	}
	const push = yield* PushService;
	// Deriving a topic is an HMAC over two constants; a failure here means the
	// crypto stack is broken, not that the request was bad
	const description = yield* push
		.describe(resource)
		.pipe(
			Effect.mapError(() =>
				davError(
					HTTP_INTERNAL_SERVER_ERROR,
					undefined,
					"could not derive the push topic",
				),
			),
		);

	props[PUSH_TRANSPORTS] = {
		[PUSH_WEB_PUSH]: {
			// Attribute plus text content: the `type` attribute is mandatory per
			// section 6.2 so other key types can be added later
			[PUSH_VAPID_PUBLIC_KEY]: {
				"@_type": VAPID_KEY_TYPE,
				"#text": description.vapidPublicKey,
			},
		},
	};
	props[PUSH_TOPIC] = description.topic;

	// Section 2.1 requires at least one trigger element; the capability table
	// guarantees that for every resource this is called for
	const triggers: Record<ClarkName, unknown> = {};
	Option.map(description.capabilities.contentDepth, (depth) => {
		triggers[PUSH_CONTENT_UPDATE] = { [DAV_DEPTH]: depthValue(depth) };
	});
	Option.map(description.capabilities.propertyDepth, (depth) => {
		triggers[PUSH_PROPERTY_UPDATE] = { [DAV_DEPTH]: depthValue(depth) };
	});
	props[PUSH_SUPPORTED_TRIGGERS] = triggers;
});
