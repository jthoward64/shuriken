// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { check } from "k6";
import encoding from "k6/encoding";
import exec from "k6/execution";
import http from "k6/http";
import { Rate, Trend } from "k6/metrics";

// k6 only accepts metrics declared in the init context, so every timed op is listed here
export const OPS = [
	"create",
	"get",
	"edit",
	"delete",
	"propfind_d1",
	"query_range",
	"query_expand",
	"multiget",
	"sync_initial",
	"sync_incr",
	"recur_override",
	"move",
	"card_create",
	"card_get",
	"card_edit",
	"card_delete",
	"card_query",
	"card_multiget",
	"card_sync_initial",
];
const trends = Object.fromEntries(
	OPS.map((op) => [op, new Trend(`op_${op}`, true)]),
);
const failures = Object.fromEntries(
	OPS.map((op) => [op, new Rate(`op_${op}_failed`)]),
);

const NS =
	'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:card="urn:ietf:params:xml:ns:carddav"';
export const XML = (body) =>
	`<?xml version="1.0" encoding="utf-8"?>\n${body.replace("%NS%", NS)}`;

export function resolve(base, href) {
	if (/^https?:\/\//u.test(href)) return href;
	const origin = base.match(/^https?:\/\/[^/]+/u)[0];
	return origin + href;
}

/** Every <response> in a multistatus as {href, status, etag, raw} */
export function multistatus(body) {
	const out = [];
	const re =
		/<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gu;
	for (const m of body.matchAll(re)) {
		const inner = m[1];
		const pick = (tag) => {
			const r = inner.match(
				new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>([^<]*)<`),
			);
			return r ? r[1].trim() : null;
		};
		out.push({
			href: decodeEntities(pick("href")),
			status: pick("status"),
			etag: pick("getetag"),
			raw: inner,
		});
	}
	return out;
}

export function syncToken(body) {
	const m = body.match(/<(?:[\w-]+:)?sync-token\b[^>]*>([^<]*)</u);
	return m ? decodeEntities(m[1].trim()) : null;
}

function decodeEntities(s) {
	return (
		s &&
		s
			.replace(/&quot;/gu, '"')
			.replace(/&amp;/gu, "&")
			.replace(/&lt;/gu, "<")
			.replace(/&gt;/gu, ">")
	);
}

export class Client {
	constructor(srv, user) {
		this.srv = srv;
		const [name, pass] = srv.creds(user);
		this.auth = `Basic ${encoding.b64encode(`${name}:${pass}`)}`;
	}

	/**
	 * Issue one request. When `op` is set (and not warming up), time it and record
	 * success: an `expect` status and, if given, `validate(res)` returning true.
	 */
	req(method, url, body, headers, op, expect, validate) {
		const params = {
			headers: { Authorization: this.auth, ...headers },
			tags: { op: op || "setup" },
			responseCallback: http.expectedStatuses({ min: 100, max: 599 }),
		};
		const res = http.request(method, url, body ?? null, params);
		const expected = expect || [200, 201, 204, 207];
		if (op && exec.scenario.name !== "warmup") {
			const statusOk = expected.includes(res.status);
			const contentOk = statusOk && (!validate || validate(res));
			failures[op].add(!contentOk);
			if (contentOk) trends[op].add(res.timings.duration);
			check(res, { [`${op} status ${expected.join("/")}`]: () => statusOk });
			if (validate) check(res, { [`${op} content`]: () => contentOk });
		}
		return res;
	}

	propfind(url, props, depth, op, validate) {
		return this.req(
			"PROPFIND",
			url,
			XML(`<d:propfind %NS%><d:prop>${props}</d:prop></d:propfind>`),
			{
				Depth: String(depth),
				"Content-Type": "application/xml; charset=utf-8",
			},
			op,
			[207],
			validate,
		);
	}

	report(url, body, depth, op, validate) {
		return this.req(
			"REPORT",
			url,
			XML(body),
			{
				Depth: String(depth),
				"Content-Type": "application/xml; charset=utf-8",
			},
			op,
			[207],
			validate,
		);
	}

	put(url, body, type, op, extra) {
		return this.req(
			"PUT",
			url,
			body,
			{ "Content-Type": `${type}; charset=utf-8`, ...extra },
			op,
			[200, 201, 204],
		);
	}

	/** Principal, calendar home and addressbook home, as absolute URLs */
	discover() {
		const principalOf = (root) => {
			const res = this.propfind(root, "<d:current-user-principal/>", 0);
			const m = res.body.match(
				/current-user-principal[^>]*>\s*<(?:[\w-]+:)?href[^>]*>([^<]*)</u,
			);
			if (!m)
				throw new Error(`no current-user-principal at ${root}: ${res.status}`);
			return resolve(root, m[1].trim());
		};
		const homeOf = (principal, prop) => {
			const res = this.propfind(principal, prop, 0);
			const tag = prop
				.match(/<([\w:-]+)/u)[1]
				.split(":")
				.pop();
			const m = res.body.match(
				new RegExp(`${tag}[^>]*>\\s*<(?:[\\w-]+:)?href[^>]*>([^<]*)<`),
			);
			if (!m) throw new Error(`no ${tag} on ${principal}: ${res.status}`);
			return resolve(principal, m[1].trim());
		};
		const calPrincipal = principalOf(this.srv.caldav);
		const cardPrincipal = principalOf(this.srv.carddav);
		return {
			principal: calPrincipal,
			calHome: homeOf(calPrincipal, "<c:calendar-home-set/>"),
			cardHome: homeOf(cardPrincipal, "<card:addressbook-home-set/>"),
		};
	}

	mkcalendar(url, name) {
		return this.req(
			"MKCALENDAR",
			url,
			XML(
				`<c:mkcalendar %NS%><d:set><d:prop><d:displayname>${name}</d:displayname>` +
					`<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>` +
					"</d:prop></d:set></c:mkcalendar>",
			),
			{ "Content-Type": "application/xml; charset=utf-8" },
		);
	}

	/** RFC 5689 extended MKCOL, the only portable way to create an address book */
	mkaddressbook(url, name) {
		return this.req(
			"MKCOL",
			url,
			XML(
				"<d:mkcol %NS%><d:set><d:prop><d:resourcetype><d:collection/><card:addressbook/></d:resourcetype>" +
					`<d:displayname>${name}</d:displayname></d:prop></d:set></d:mkcol>`,
			),
			{ "Content-Type": "application/xml; charset=utf-8" },
		);
	}

	/** Delete then recreate, so a collection starts empty */
	freshCollection(url, kind, name) {
		this.req("DELETE", url);
		const res =
			kind === "calendar"
				? this.mkcalendar(url, name)
				: this.mkaddressbook(url, name);
		if (res.status !== 201)
			throw new Error(`create ${kind} ${url}: ${res.status} ${res.body}`);
	}
}
