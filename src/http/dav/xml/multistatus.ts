// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// RFC 4918 §9.1 — 207 Multi-Status XML response builder
//
// Accepts property maps keyed by Clark notation ({uri}localname) and produces
// a well-formed 207 Multi-Status XML body.  All namespace prefix assignments
// are resolved once via a shared NsRegistry so declarations appear exactly
// once on D:multistatus.
//
// Dead properties stored in clientProperties JSONB are already in Clark form;
// they flow through this module without any extra conversion.
// ---------------------------------------------------------------------------

import { Effect } from "effect";
import type { ClarkName } from "#src/data/ir.ts";
import {
	serializeXmlAttributes,
	serializeXmlChildren,
} from "#src/http/dav/xml/builder.ts";
import { makeNsRegistry } from "#src/http/dav/xml/ns.ts";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * A single propstat block: a map of Clark-keyed properties and an HTTP status.
 *
 * For found properties (200) include the property values.
 * For not-found properties (404) only the Clark keys are needed; values are
 * ignored — the spec requires an empty <D:prop> in the 404 propstat.
 */
export interface Propstat {
	/** Clark-keyed property map.  Values are serialised as an XML object tree. */
	readonly props: Readonly<Record<ClarkName, unknown>>;
	/** HTTP status code for this propstat block. */
	readonly status: number;
}

/**
 * A single <D:response> entry in the multistatus body.
 */
export interface DavResponse {
	/** Absolute URL path for this resource (the <D:href> value). */
	readonly href: string;
	readonly propstats: ReadonlyArray<Propstat>;
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

const STATUS_REASONS: Readonly<Record<number, string>> = {
	200: "OK",
	201: "Created",
	204: "No Content",
	207: "Multi-Status",
	400: "Bad Request",
	401: "Unauthorized",
	403: "Forbidden",
	404: "Not Found",
	405: "Method Not Allowed",
	409: "Conflict",
	412: "Precondition Failed",
	413: "Request Entity Too Large",
	415: "Unsupported Media Type",
	423: "Locked",
	424: "Failed Dependency",
	500: "Internal Server Error",
	501: "Not Implemented",
};

/** Format an HTTP status as the string required in <D:status>. */
const statusLine = (status: number): string =>
	`HTTP/1.1 ${status} ${STATUS_REASONS[status] ?? String(status)}`;

/**
 * Build a 207 Multi-Status XML string from an array of DavResponse entries.
 *
 * Clark-notation keys anywhere in the property values are written as
 * prefix:localname through one shared NsRegistry, whose xmlns:* declarations
 * all go on D:multistatus.
 *
 * When `syncToken` is provided (RFC 6578 DAV:sync-collection), it is emitted
 * as `<D:sync-token>` inside `<D:multistatus>`.
 */
export const buildMultistatus = (
	responses: ReadonlyArray<DavResponse>,
	syncToken?: string,
): Effect.Effect<string, never> =>
	Effect.sync(() => {
		const ns = makeNsRegistry();
		// Registered first so DAV: always takes the "D" prefix
		ns.toXmlKey("{DAV:}multistatus" as ClarkName);
		const tagName = (key: string): string =>
			key.startsWith("{") ? ns.toXmlKey(key as ClarkName) : key;

		// One flat string per response rather than a rope across all of them
		const parts = responses.map((resp) =>
			serializeXmlChildren(
				{
					"D:response": {
						"D:href": resp.href,
						"D:propstat": resp.propstats.map((ps) => ({
							"D:prop": ps.props,
							"D:status": statusLine(ps.status),
						})),
					},
				},
				tagName,
			),
		);
		if (syncToken !== undefined) {
			parts.push(serializeXmlChildren({ "D:sync-token": syncToken }));
		}
		const body = parts.join("");
		const attrs = serializeXmlAttributes(ns.declarations());
		return body === ""
			? `<D:multistatus${attrs}/>`
			: `<D:multistatus${attrs}>${body}</D:multistatus>`;
	});

/**
 * Wrap a buildMultistatus result in a 207 Response.
 *
 * When `syncToken` is provided (RFC 6578 DAV:sync-collection), it is emitted
 * as `<D:sync-token>` inside `<D:multistatus>`.
 */
export const multistatusResponse = (
	responses: ReadonlyArray<DavResponse>,
	syncToken?: string,
): Effect.Effect<Response, never> =>
	buildMultistatus(responses, syncToken).pipe(
		Effect.map(
			(body) =>
				new Response(body, {
					status: 207,
					headers: { "Content-Type": "application/xml; charset=utf-8" },
				}),
		),
	);
