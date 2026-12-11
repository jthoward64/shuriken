// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect } from "effect";
import { buildXml, serializeXmlChildren } from "./builder.ts";
import { parseXml } from "./parser.ts";

// ---------------------------------------------------------------------------
// buildXml
//
// Tree conventions: "@_" attributes, "#text" character data, empty values
// self-closing, compact output.
// ---------------------------------------------------------------------------

/** True when a parsed XML node is an element object rather than text */
const isElement = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

/** Read a parsed XML node as an element, failing the test when it is not one */
const element = (value: unknown): Record<string, unknown> => {
	if (!isElement(value)) {
		throw new Error(`expected an XML element, got ${typeof value}`);
	}
	return value;
};

describe("buildXml", () => {
	// --- Output format -------------------------------------------------------

	it("produces compact output with no newlines or extra whitespace (format: false)", async () => {
		const xml = await Effect.runPromise(
			buildXml({ "D:root": { "@_xmlns:D": "DAV:", "D:child": "hello" } }),
		);
		expect(xml).not.toContain("\n");
	});

	// --- Attribute rendering -------------------------------------------------

	it("renders @_-prefixed keys as XML attributes on the element", async () => {
		const xml = await Effect.runPromise(
			buildXml({ root: { "@_xmlns": "DAV:", "@_version": "1.0" } }),
		);
		expect(xml).toContain('xmlns="DAV:"');
		expect(xml).toContain('version="1.0"');
	});

	it("renders namespace-prefixed attributes", async () => {
		const xml = await Effect.runPromise(
			buildXml({ "D:root": { "@_xmlns:D": "DAV:" } }),
		);
		expect(xml).toContain('xmlns:D="DAV:"');
	});

	// --- Empty node suppression (suppressEmptyNode: true) --------------------

	it("renders elements with empty-string value as self-closing tags", async () => {
		const xml = await Effect.runPromise(
			buildXml({
				"D:prop": {
					"@_xmlns:D": "DAV:",
					"D:getcontenttype": "",
					"D:getetag": "",
				},
			}),
		);
		expect(xml).toContain("<D:getcontenttype/>");
		expect(xml).toContain("<D:getetag/>");
	});

	// --- Arrays → repeated same-named elements ------------------------------

	it("serializes an array as repeated sibling elements with the same tag", async () => {
		// Arrays in the input object produce multiple elements with the same name.
		// This is how multi-value PROPFIND responses are constructed.
		const xml = await Effect.runPromise(
			buildXml({
				"D:multistatus": {
					"@_xmlns:D": "DAV:",
					"D:response": [
						{ "D:href": "/a/", "D:status": "HTTP/1.1 200 OK" },
						{ "D:href": "/b/", "D:status": "HTTP/1.1 404 Not Found" },
					],
				},
			}),
		);
		// Both hrefs must appear in the output
		expect(xml).toContain("/a/");
		expect(xml).toContain("/b/");
		// Two D:response opening tags
		const matches = xml.match(/<D:response/gu);
		expect(matches?.length).toBe(2);
	});

	// --- Round-trip: build then parse ----------------------------------------

	it("round-trips a DAV error body: build → parse returns equivalent structure", async () => {
		const obj = {
			"D:error": {
				"@_xmlns:D": "DAV:",
				"D:need-privileges": "",
			},
		};
		const xml = await Effect.runPromise(buildXml(obj));
		const parsed = element(await Effect.runPromise(parseXml(xml)));

		const error = element(parsed["D:error"]);
		expect(error["@_xmlns:D"]).toBe("DAV:");
		expect("D:need-privileges" in error).toBe(true);
	});

	it("round-trips a multistatus response: hrefs and statuses survive intact", async () => {
		const obj = {
			"D:multistatus": {
				"@_xmlns:D": "DAV:",
				"D:response": [
					{ "D:href": "/dav/principals/alice/", "D:status": "HTTP/1.1 200 OK" },
					{
						"D:href": "/dav/principals/bob/",
						"D:status": "HTTP/1.1 403 Forbidden",
					},
				],
			},
		};
		const xml = await Effect.runPromise(buildXml(obj));
		const parsed = element(await Effect.runPromise(parseXml(xml)));

		const raw = element(parsed["D:multistatus"])["D:response"];
		expect(Array.isArray(raw)).toBe(true);
		const responses = (Array.isArray(raw) ? raw : []).map(element);
		expect(responses[0]?.["D:href"]).toBe("/dav/principals/alice/");
		expect(responses[1]?.["D:status"]).toBe("HTTP/1.1 403 Forbidden");
	});

	// --- Exact output --------------------------------------------------------

	it("escapes the five XML entities in text and attribute values", async () => {
		const xml = await Effect.runPromise(
			buildXml({ a: { "@_v": `<&>'"`, "#text": `<&>'"` } }),
		);
		expect(xml).toBe(
			'<a v="&lt;&amp;&gt;&apos;&quot;">&lt;&amp;&gt;&apos;&quot;</a>',
		);
	});

	it("self-closes empty strings, empty objects and null, and skips undefined", async () => {
		const xml = await Effect.runPromise(
			buildXml({ r: { a: "", b: {}, c: null, d: undefined, e: 0 } }),
		);
		expect(xml).toBe("<r><a/><b/><c/><e>0</e></r>");
	});

	it('writes an attribute valued exactly "true" as a bare name', async () => {
		const xml = await Effect.runPromise(
			buildXml({ a: { "@_on": "true", "@_off": "false" } }),
		);
		expect(xml).toBe('<a on off="false"/>');
	});

	it("keeps an array's items, null included, in order", async () => {
		const xml = await Effect.runPromise(
			buildXml({ r: { a: ["x", null, "y"] } }),
		);
		expect(xml).toBe("<r><a>x</a><a/><a>y</a></r>");
	});

	it("mixes character data with child elements", async () => {
		const xml = await Effect.runPromise(
			buildXml({ a: { "#text": "t", b: "u", "@_k": "v" } }),
		);
		expect(xml).toBe('<a k="v">t<b>u</b></a>');
	});
});

describe("serializeXmlChildren", () => {
	it("maps element keys but not attribute keys through the tag-name function", () => {
		const xml = serializeXmlChildren(
			{ "{x}a": { "@_{x}attr": "1", "{x}b": "" } },
			(key) => key.replace("{x}", "x:"),
		);
		expect(xml).toBe('<x:a {x}attr="1"><x:b/></x:a>');
	});
});
