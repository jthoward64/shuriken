// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Option } from "effect";
import { isClientTrusted } from "#src/http/trusted-proxy.ts";

const DAV_MOUNT = "/dav";

// One or more path segments of unreserved characters, none of them "." or "..", no trailing slash
const MOUNT_SHAPE = /^(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9._~-]+)+$/u;
const TRAILING_SLASH = /\/$/u;

/** Where the DAV tree is mounted for one request, and the URL routing sees */
export interface DavMount {
	// The public DAV root, absolute and without a trailing slash
	readonly davRoot: string;
	// The request URL with a public mount replaced by /dav
	readonly url: URL;
}

const under = (pathname: string, mount: string): boolean =>
	pathname === mount || pathname.startsWith(`${mount}/`);

/**
 * The DAV mount for a request. A trusted proxy may serve the tree under
 * another prefix and name it in `X-Script-Name` (the WSGI convention Radicale
 * follows): hrefs then use that prefix, and a request under it is routed as
 * if under /dav. Anyone else, or no header, gets /dav.
 */
export const resolveDavMount = (
	publicUrl: URL,
	headers: Headers,
	clientIp: Option.Option<string>,
	trustedProxies: string,
): DavMount => {
	const raw =
		headers.get("x-script-name")?.trim().replace(TRAILING_SLASH, "") ?? "";
	const mount =
		raw !== "" &&
		MOUNT_SHAPE.test(raw) &&
		raw !== DAV_MOUNT &&
		isClientTrusted(clientIp, trustedProxies)
			? raw
			: DAV_MOUNT;
	if (mount === DAV_MOUNT || !under(publicUrl.pathname, mount)) {
		return { davRoot: `${publicUrl.origin}${mount}`, url: publicUrl };
	}
	const url = new URL(publicUrl);
	url.pathname = `${DAV_MOUNT}${publicUrl.pathname.slice(mount.length)}`;
	return { davRoot: `${publicUrl.origin}${mount}`, url };
};

/** A URL a client sent (a Destination, an href) as routing sees it: under /dav when it names the public DAV root */
export const toInternalDavUrl = (url: URL, davRoot: string): URL => {
	const root = new URL(davRoot);
	if (url.origin !== root.origin || !under(url.pathname, root.pathname)) {
		return url;
	}
	const internal = new URL(url);
	internal.pathname = `${DAV_MOUNT}${url.pathname.slice(root.pathname.length)}`;
	return internal;
};
