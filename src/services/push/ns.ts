// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Clark-name constants for WebDAV-Push (draft section 1.4).
//
// The draft's elements live in a vendor namespace rather than an
// `urn:ietf:params:xml:ns:` one because it is an Independent Submission, not
// an IETF consensus document. The URI below is normative all the same: it is
// what DAVx5 sends and matches against.
// ---------------------------------------------------------------------------

import { cn } from "#src/data/ir.ts";

export const PUSH_NS = "https://bitfire.at/webdav-push";

// Properties (draft section 2.1)
export const PUSH_TRANSPORTS = cn(PUSH_NS, "transports");
export const PUSH_TOPIC = cn(PUSH_NS, "topic");
export const PUSH_SUPPORTED_TRIGGERS = cn(PUSH_NS, "supported-triggers");

// Transport advertisement (draft section 6)
export const PUSH_WEB_PUSH = cn(PUSH_NS, "web-push");
export const PUSH_VAPID_PUBLIC_KEY = cn(PUSH_NS, "vapid-public-key");

// Registration (draft section 3.1)
export const PUSH_REGISTER = cn(PUSH_NS, "push-register");
export const PUSH_SUBSCRIPTION = cn(PUSH_NS, "subscription");
export const PUSH_WEB_PUSH_SUBSCRIPTION = cn(PUSH_NS, "web-push-subscription");
export const PUSH_RESOURCE = cn(PUSH_NS, "push-resource");
export const PUSH_CONTENT_ENCODING_EL = cn(PUSH_NS, "content-encoding");
export const PUSH_SUBSCRIPTION_PUBLIC_KEY = cn(
	PUSH_NS,
	"subscription-public-key",
);
export const PUSH_AUTH_SECRET = cn(PUSH_NS, "auth-secret");
export const PUSH_TRIGGER = cn(PUSH_NS, "trigger");
export const PUSH_CONTENT_UPDATE = cn(PUSH_NS, "content-update");
export const PUSH_PROPERTY_UPDATE = cn(PUSH_NS, "property-update");
export const PUSH_EXPIRES = cn(PUSH_NS, "expires");

// Notification (draft section 4.1)
export const PUSH_MESSAGE = cn(PUSH_NS, "push-message");

// The section 3.1.3 preconditions live in src/domain/errors.ts as
// PushPrecondition, alongside the DAV and CalDAV ones, so the router's 403
// renderer expands them the same way.

/** The `type` attribute both key elements carry, per sections 6.2 and 6.3 */
export const VAPID_KEY_TYPE = "p256ecdsa";
export const SUBSCRIPTION_KEY_TYPE = "p256dh";
