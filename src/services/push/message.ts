// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Push message bodies (draft section 4.1).
//
// A push message names the affected resource by its topic and says what kind
// of update happened. A content update also carries the post-change
// {DAV:}sync-token so a client that is already at that token can ignore the
// message rather than re-syncing for nothing.
//
// Built with literal prefixes rather than the Clark/NsRegistry path used for
// multistatus responses: this document is not a DAV response, it has a fixed
// two-namespace shape, and the client matches on the namespace URI regardless
// of prefix.
// ---------------------------------------------------------------------------

import { Option } from "effect";
import { buildXml } from "#src/http/dav/xml/builder.ts";
import { traced } from "#src/observability/traced.ts";
import { PUSH_NS } from "#src/services/push/ns.ts";

const DAV_NS = "DAV:";
const XML_DECLARATION = '<?xml version="1.0" encoding="utf-8"?>';

/** RFC 6578 sync-token URN, matching the form PROPFIND emits */
const SYNC_TOKEN_PREFIX = "urn:ietf:params:xml:ns:sync:";

/**
 * A content update. The sync token is absent for a resource that has none of
 * its own - a collection home, or a principal - in which case the client is
 * told only that something changed.
 */
export interface ContentUpdate {
	readonly syncToken: Option.Option<number>;
}

export interface PushMessage {
	readonly topic: string;
	readonly contentUpdate: Option.Option<ContentUpdate>;
	readonly propertyUpdate: boolean;
}

const rootAttributes = {
	"@_xmlns:P": PUSH_NS,
	"@_xmlns:D": DAV_NS,
};

/**
 * Serializes a push message. Content and property updates share one message
 * when both are pending for a resource, which is what section 4.3 asks for:
 * merging must not lose the fact that a property update happened.
 */
export const buildPushMessage = traced("push.buildMessage")(function* (
	message: PushMessage,
) {
	const contentUpdate = Option.map(message.contentUpdate, (update) =>
		Option.match(update.syncToken, {
			onNone: () => "",
			onSome: (token) => ({ "D:sync-token": `${SYNC_TOKEN_PREFIX}${token}` }),
		}),
	);
	const body = yield* buildXml({
		"P:push-message": {
			...rootAttributes,
			"P:topic": message.topic,
			...Option.match(contentUpdate, {
				onNone: () => ({}),
				onSome: (value) => ({ "P:content-update": value }),
			}),
			...(message.propertyUpdate ? { "P:property-update": "" } : {}),
		},
	});
	return `${XML_DECLARATION}${body}`;
});

/**
 * The VAPID key-rotation message (draft section 6.2.1): a property update
 * naming the `transports` property, and deliberately no topic. A client that
 * receives it must treat its cached VAPID key as dead and re-subscribe.
 */
export const buildKeyRotationMessage = traced("push.buildKeyRotation")(
	function* () {
		const body = yield* buildXml({
			"P:push-message": {
				...rootAttributes,
				"P:property-update": { "D:prop": { "P:transports": "" } },
			},
		});
		return `${XML_DECLARATION}${body}`;
	},
);
