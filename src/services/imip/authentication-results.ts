// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Option } from "effect";

/** One `method=result` entry of an Authentication-Results header field (RFC 8601 §2.2) */
export interface AuthResult {
	// Lowercased, without a method version
	readonly method: string;
	// Lowercased
	readonly result: string;
	// Keyed by lowercased `ptype.property`
	readonly properties: ReadonlyMap<string, string>;
}

/** A parsed Authentication-Results header field */
export interface AuthResults {
	// Lowercased
	readonly authservId: string;
	readonly results: ReadonlyArray<AuthResult>;
}

// Drops `(comments)`, which may nest, keeping quoted strings intact
const stripComments = (raw: string): string => {
	let out = "";
	let depth = 0;
	let quoted = false;
	let escaped = false;
	const keep = (ch: string) => {
		if (depth === 0) {
			out += ch;
		}
	};
	for (const ch of raw) {
		if (escaped || ch === "\\") {
			keep(ch);
			escaped = !escaped;
			continue;
		}
		if (quoted) {
			out += ch;
			quoted = ch !== '"';
			continue;
		}
		if (ch === "(" || ch === ")") {
			depth = ch === "(" ? depth + 1 : Math.max(0, depth - 1);
			continue;
		}
		keep(ch);
		quoted = depth === 0 && ch === '"';
	}
	return out;
};

// Splits at `;` outside quoted strings
const splitResinfo = (payload: string): ReadonlyArray<string> => {
	const parts: Array<string> = [];
	let current = "";
	let quoted = false;
	let escaped = false;
	for (const ch of payload) {
		if (escaped) {
			escaped = false;
		} else if (ch === "\\") {
			escaped = true;
		} else if (ch === '"') {
			quoted = !quoted;
		} else if (ch === ";" && !quoted) {
			parts.push(current);
			current = "";
			continue;
		}
		current += ch;
	}
	parts.push(current);
	return parts;
};

const unquote = (value: string): string =>
	value.startsWith('"') && value.endsWith('"') && value.length >= 2
		? value.slice(1, -1).replace(/\\(.)/gu, "$1")
		: value;

// `name=value` pairs; a quoted value may hold spaces and `;`
const PAIR = /([A-Za-z0-9_./-]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^\s"]+)/gu;
// A method's optional version, `dkim/1`
const METHOD_VERSION = /\/\d+$/u;
const WHITESPACE = /\s+/u;
const MAILTO = /^mailto:/iu;

const resultOf = (resinfo: string): Option.Option<AuthResult> => {
	const pairs = [...resinfo.matchAll(PAIR)].map(
		(m) => [m[1] ?? "", unquote(m[2] ?? "")] as const,
	);
	return Option.map(Option.fromNullishOr(pairs[0]), ([method, result]) => ({
		method: method.toLowerCase().replace(METHOD_VERSION, ""),
		result: result.toLowerCase(),
		properties: new Map(
			pairs
				.slice(1)
				.filter(([name]) => name.includes("."))
				.map(([name, value]) => [name.toLowerCase(), value]),
		),
	}));
};

/** An Authentication-Results header field's value (RFC 8601 §2.2), absent when it names no authserv-id */
export const parseAuthenticationResults = (
	raw: string,
): Option.Option<AuthResults> => {
	const [head = "", ...resinfo] = splitResinfo(stripComments(raw));
	const authservId = unquote(head.trim().split(WHITESPACE)[0] ?? "");
	return authservId === ""
		? Option.none()
		: Option.some({
				authservId: authservId.toLowerCase(),
				results: resinfo.flatMap((r) => Option.toArray(resultOf(r))),
			});
};

// `header.from` names a domain (RFC 7489 §11.2); an address is reduced to its domain
const domainOf = (value: string): string =>
	(value.includes("@") ? value.slice(value.lastIndexOf("@") + 1) : value)
		.trim()
		.toLowerCase();

const addressDomain = (address: string): string =>
	domainOf(address.replace(MAILTO, ""));

/**
 * Whether inbound iMIP may act for these originators: with no trusted
 * authserv-ids nothing is checked (RFC 8601 §7.1); otherwise every
 * originator's domain needs a `dmarc=pass` from a trusted authserv-id.
 */
export const originatorsAuthenticated = (
	trustedAuthservIds: ReadonlyArray<string>,
	headerValues: ReadonlyArray<string>,
	originators: ReadonlyArray<string>,
): boolean => {
	if (trustedAuthservIds.length === 0) {
		return true;
	}
	const passed = new Set(
		headerValues
			.flatMap((raw) => Option.toArray(parseAuthenticationResults(raw)))
			.filter((r) => trustedAuthservIds.includes(r.authservId))
			.flatMap((r) => r.results)
			.filter((r) => r.method === "dmarc" && r.result === "pass")
			.flatMap((r) =>
				Option.toArray(Option.fromNullishOr(r.properties.get("header.from"))),
			)
			.map(domainOf),
	);
	return (
		originators.length > 0 &&
		originators.every((o) => passed.has(addressDomain(o)))
	);
};
