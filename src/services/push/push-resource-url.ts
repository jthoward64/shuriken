// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// PushResourceUrl — the client-supplied endpoint a push message is POSTed to.
//
// Draft section 3.2 makes the push resource the subscription's identity: a
// second registration of the same one must update the first rather than add a
// duplicate. URLs are not canonical, though, so a client that re-sends its
// endpoint with a different host case or an explicit :443 would otherwise
// register twice and receive every notification twice from then on.
//
// This parses to a branded, normalized value at the DAV edge, so the service
// layer and the unique index both work on one spelling per endpoint.
//
// Normalization is deliberately limited to the components RFC 3986 section
// 6.2.2 makes case-insensitive - the scheme and the host - plus dropping the
// default port. The path and query are left byte-exact: a push endpoint's path
// is an opaque bearer token, and re-encoding a %2F or changing its case would
// send the notification somewhere else, or nowhere.
// ---------------------------------------------------------------------------

import { type Brand, Option } from "effect";

export type PushResourceUrl = string & Brand.Brand<"PushResourceUrl">;

/** Matches the CHECK constraint on push_subscription.push_resource */
const PUSH_RESOURCE_MAX_LENGTH = 2048;

/**
 * Parses and normalizes a push resource. `None` when the value is not an
 * absolute `https:` URL, carries credentials or a fragment, or is too long to
 * store.
 *
 * TLS is required rather than preferred: RFC 8030 section 8 and draft section
 * 7.3 both make HTTP over TLS a MUST for every Web Push exchange, and the
 * message body, though encrypted, is addressed by a bearer-token URL that
 * cleartext would expose.
 */
export const parsePushResourceUrl = (
	raw: string,
): Option.Option<PushResourceUrl> => {
	if (raw.length > PUSH_RESOURCE_MAX_LENGTH) {
		return Option.none();
	}

	const parsed = URL.parse(raw);
	if (parsed === null) {
		return Option.none();
	}

	// `URL` already lowercases the scheme and host and drops a default port,
	// so the remaining work is rejecting what must not be accepted at all.
	if (parsed.protocol !== "https:") {
		return Option.none();
	}
	if (parsed.username !== "" || parsed.password !== "") {
		return Option.none();
	}
	if (parsed.hash !== "") {
		return Option.none();
	}

	const normalized = parsed.href;
	return normalized.length > PUSH_RESOURCE_MAX_LENGTH
		? Option.none()
		: Option.some(normalized as PushResourceUrl);
};
