// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect } from "effect";

// ---------------------------------------------------------------------------
// Object tree -> compact XML
//
// The tree shape is fast-xml-parser's: `@_`-prefixed keys are attributes,
// `#text` is character data, an array repeats its element, and an empty
// string, empty object or null is a self-closing element. Attribute values of
// exactly "true" are emitted as bare names.
//
// Pure functions — not an Effect.Service.  DAV handlers import directly.
// ---------------------------------------------------------------------------

/** Maps an element key from the tree to the tag name written */
export type XmlTagName = (key: string) => string;

const ATTR_PREFIX = "@_";
const TEXT_KEY = "#text";

const ENTITIES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	"'": "&apos;",
	'"': "&quot;",
};
const NEEDS_ESCAPE = /[&<>'"]/u;
const ESCAPE = /[&<>'"]/gu;

const escapeXml = (text: string): string =>
	NEEDS_ESCAPE.test(text)
		? text.replace(ESCAPE, (c) => ENTITIES[c] ?? c)
		: text;

const isProcessingInstruction = (tag: string): boolean => tag.startsWith("?");

type XmlNode = Readonly<Record<string, unknown>>;

/** Output pieces, joined once so the result is a flat string rather than a deep rope */
type Sink = Array<string>;

const isNode = (value: unknown): value is XmlNode =>
	typeof value === "object" && value !== null;

const emptyElement = (out: Sink, tag: string, attrs: string): void => {
	out.push(
		isProcessingInstruction(tag) ? `<${tag}${attrs}?>` : `<${tag}${attrs}/>`,
	);
};

const textElement = (
	out: Sink,
	tag: string,
	value: unknown,
	attrs: string,
): void => {
	const text = typeof value === "string" ? escapeXml(value) : String(value);
	if (isProcessingInstruction(tag) || text === "") {
		emptyElement(out, tag, attrs);
	} else {
		out.push(`<${tag}${attrs}>`, text, `</${tag}>`);
	}
};

const attributes = (node: XmlNode): string => {
	let attrs = "";
	for (const key of Object.keys(node)) {
		const value = node[key];
		if (key.startsWith(ATTR_PREFIX) && value != null && !isNode(value)) {
			const text = escapeXml(String(value));
			const name = key.slice(ATTR_PREFIX.length);
			attrs += text === "true" ? ` ${name}` : ` ${name}="${text}"`;
		}
	}
	return attrs;
};

const writeArray = (
	out: Sink,
	tag: string,
	items: ReadonlyArray<unknown>,
	tagName: XmlTagName,
): void => {
	for (const item of items) {
		if (item === null) {
			emptyElement(out, tag, "");
		} else if (isNode(item)) {
			writeElement(out, tag, item, tagName);
		} else if (item !== undefined) {
			textElement(out, tag, item, "");
		}
	}
};

const writeChild = (
	out: Sink,
	key: string,
	value: unknown,
	tagName: XmlTagName,
): void => {
	if (value === null) {
		emptyElement(out, tagName(key), "");
	} else if (Array.isArray(value)) {
		writeArray(out, tagName(key), value, tagName);
	} else if (isNode(value)) {
		writeElement(out, tagName(key), value, tagName);
	} else if (key !== TEXT_KEY) {
		textElement(out, tagName(key), value, "");
	} else {
		const text = escapeXml(String(value));
		if (text !== "") {
			out.push(text);
		}
	}
};

const writeChildren = (out: Sink, node: XmlNode, tagName: XmlTagName): void => {
	for (const key of Object.keys(node)) {
		const value = node[key];
		const isAttr = key.startsWith(ATTR_PREFIX) && !isNode(value);
		if (value !== undefined && !isAttr) {
			writeChild(out, key, value, tagName);
		}
	}
};

const writeElement = (
	out: Sink,
	tag: string,
	node: XmlNode,
	tagName: XmlTagName,
): void => {
	const attrs = attributes(node);
	if (isProcessingInstruction(tag)) {
		emptyElement(out, tag, attrs);
		return;
	}
	if (node[TEXT_KEY] !== undefined && Object.keys(node).length === 1) {
		textElement(out, tag, node[TEXT_KEY], attrs);
		return;
	}
	const open = out.length;
	out.push(`<${tag}${attrs}>`);
	writeChildren(out, node, tagName);
	if (out.length === open + 1) {
		out[open] = `<${tag}${attrs}/>`;
	} else {
		out.push(`</${tag}>`);
	}
};

const keepTagName: XmlTagName = (key) => key;

/** Serialises a node's attributes, mapping nothing */
export const serializeXmlAttributes = (node: XmlNode): string =>
	attributes(node);

/** Serialises the children of a node, mapping each element key through `tagName` */
export const serializeXmlChildren = (
	node: XmlNode,
	tagName: XmlTagName = keepTagName,
): string => {
	const out: Sink = [];
	writeChildren(out, node, tagName);
	return out.join("");
};

/** Serialise an object tree to an XML string. */
export const buildXml = (obj: unknown): Effect.Effect<string, never> =>
	Effect.sync(() => (isNode(obj) ? serializeXmlChildren(obj) : ""));
