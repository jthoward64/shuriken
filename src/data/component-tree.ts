// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Schema, SchemaGetter, SchemaIssue } from "effect";
import {
	type ContentLine,
	ContentLineSchema,
	ContentLinesCodec,
	serializeContentLines,
} from "./content-line.ts";

// ---------------------------------------------------------------------------
// RawComponent — structurally parsed but properties not yet type-inferred
//
// This is the stack-based BEGIN:/END: layer shared by both iCalendar and vCard.
// Properties remain as ContentLines here; format-specific value-type inference
// is applied by the format codec on top.
// ---------------------------------------------------------------------------

export interface RawComponent {
	readonly name: string;
	readonly contentLines: ReadonlyArray<ContentLine>;
	readonly children: ReadonlyArray<RawComponent>;
}

export const RawComponentSchema: Schema.Codec<RawComponent> = Schema.Struct({
	name: Schema.String,
	contentLines: Schema.Array(ContentLineSchema),
	children: Schema.Array(Schema.suspend(() => RawComponentSchema)),
});

// ---------------------------------------------------------------------------
// Parsing helpers (pure — throw on error)
// ---------------------------------------------------------------------------

interface MutableComponent {
	name: string;
	contentLines: Array<ContentLine>;
	children: Array<MutableComponent>;
}

/**
 * Pop the innermost open component, attaching it to its parent or adopting it
 * as the tree's single root. Returns the root as it stands after the close.
 */
const closeComponent = (
	stack: Array<MutableComponent>,
	root: RawComponent | null,
	componentName: string,
): RawComponent | null => {
	const top = stack.pop();
	if (top === undefined) {
		throw new Error(`Unexpected END:${componentName} — no open component`);
	}
	if (top.name !== componentName) {
		throw new Error(
			`Mismatched END: expected END:${top.name} but got END:${componentName}`,
		);
	}
	const parent = stack.at(-1);
	if (parent !== undefined) {
		parent.children.push(top);
		// A nested close only fills in a child; the root is decided at depth 0
		return root;
	}
	if (root !== null) {
		throw new Error(
			`Multiple root components: found a second root "${componentName}" after "${root.name}"`,
		);
	}
	return top;
};

/**
 * Drive a stack to convert a flat ContentLine sequence into a RawComponent tree.
 * BEGIN:X pushes a new frame; END:X pops and attaches it to the parent.
 * Throws a descriptive string on structural errors.
 */
const buildTree = (lines: ReadonlyArray<ContentLine>): RawComponent => {
	const stack: Array<MutableComponent> = [];
	let root: RawComponent | null = null;

	for (const line of lines) {
		if (line.name === "BEGIN") {
			const componentName = line.rawValue.toUpperCase();
			stack.push({ name: componentName, contentLines: [], children: [] });
			continue;
		}
		if (line.name === "END") {
			root = closeComponent(stack, root, line.rawValue.toUpperCase());
			continue;
		}
		const current = stack.at(-1);
		if (current === undefined) {
			throw new Error(`Property "${line.name}" appears outside any component`);
		}
		current.contentLines.push(line);
	}

	if (stack.length > 0) {
		const unclosed = stack.map((c) => c.name).join(", ");
		throw new Error(`Unclosed components at end of input: ${unclosed}`);
	}
	if (root === null) {
		throw new Error("No root component found — input is empty or has no BEGIN");
	}

	return root;
};

/**
 * Flatten a RawComponent tree back to a ContentLine sequence.
 * Emits BEGIN:name, the component's own contentLines, all children
 * (recursively), then END:name.
 */
const flattenTree = (component: RawComponent): Array<ContentLine> => [
	{ name: "BEGIN", params: [], rawValue: component.name },
	...component.contentLines,
	...component.children.flatMap(flattenTree),
	{ name: "END", params: [], rawValue: component.name },
];

/** Serialises a component tree as content-line text, without schema validation */
export const serializeRawComponent = (component: RawComponent): string =>
	serializeContentLines(flattenTree(component));

// ---------------------------------------------------------------------------
// RawComponentCodec
//
// Schema<RawComponent, ReadonlyArray<ContentLine>>
//   decode: ReadonlyArray<ContentLine> → RawComponent
//   encode: RawComponent → ReadonlyArray<ContentLine>
// ---------------------------------------------------------------------------

export const RawComponentCodec: Schema.Codec<
	RawComponent,
	ReadonlyArray<ContentLine>
> = Schema.Array(ContentLineSchema).pipe(
	Schema.decodeTo(RawComponentSchema, {
		decode: SchemaGetter.transformEffect((lines: ReadonlyArray<ContentLine>) =>
			Effect.try({
				try: () => buildTree(lines),
				catch: (e) =>
					new SchemaIssue.InvalidValue(
						{
							message: String(e),
						},
						lines,
					),
			}),
		),
		encode: SchemaGetter.transformEffect((component: RawComponent) =>
			Effect.try({
				try: () => flattenTree(component),
				catch: (e) =>
					new SchemaIssue.InvalidValue(
						{
							message: String(e),
						},
						component,
					),
			}),
		),
	}),
);

// ---------------------------------------------------------------------------
// TextToRawComponentCodec
//
// Convenience composition: Schema<RawComponent, string>
// Composes ContentLinesCodec → RawComponentCodec so format codecs can build
// on top of a single string-to-tree stage.
// ---------------------------------------------------------------------------

export const TextToRawComponentCodec: Schema.Codec<RawComponent, string> =
	ContentLinesCodec.pipe(Schema.decodeTo(RawComponentCodec));
