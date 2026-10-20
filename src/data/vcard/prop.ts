// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { structuredText } from "#src/data/format-utils.ts";
import type { IrProperty, IrValue } from "#src/data/ir.ts";

const ITEM_GROUP_PREFIX = /^item(\d+)\./iu;

// ---------------------------------------------------------------------------
// Generic vCard IR property helpers, group- and multi-TYPE-aware.
//
// vCard (Apple/Google, RFC 6350 §3.3) uses two conventions naive name/TYPE
// reads miss:
//   * GROUP prefixes — `item1.EMAIL` is an EMAIL scoped to group `item1` (which
//     ties it to a sibling `item1.X-ABLABEL`). Match on the base name; expose
//     the group separately.
//   * Repeated TYPE params — `TYPE=HOME;TYPE=VOICE;TYPE=pref` rather than the
//     comma-joined `TYPE=HOME,VOICE`. `getTypeTokens` collects both forms.
// ---------------------------------------------------------------------------

/** The group prefix of a property name (`item1.EMAIL` → `item1`), or "". */
export const groupOf = (name: string): string => {
	const dot = name.lastIndexOf(".");
	return dot === -1 ? "" : name.slice(0, dot);
};

/** The property name without its group prefix (`item1.EMAIL` → `EMAIL`). */
export const baseName = (name: string): string => {
	const dot = name.lastIndexOf(".");
	return dot === -1 ? name : name.slice(dot + 1);
};

/**
 * Prefix under which a 3.0 `LABEL` property's own parameters are parked on the
 * ADR that absorbs it, since a 4.0 `LABEL=` parameter cannot carry parameters
 * of its own. Shared by the upgrade that parks them and the downgrade that
 * restores them.
 */
export const LABEL_PARAM_PREFIX = "X-SKN-LABEL-PARAM-";

/** Highest existing `itemN` group index across the given properties, or 0. */
export const maxItemGroup = (props: ReadonlyArray<IrProperty>): number => {
	let max = 0;
	for (const p of props) {
		const m = ITEM_GROUP_PREFIX.exec(p.name);
		const n = m?.[1];
		if (n !== undefined) {
			max = Math.max(max, Number.parseInt(n, 10));
		}
	}
	return max;
};

/** True when `prop`'s base name equals `base` (group-insensitive). */
export const isProp = (prop: IrProperty, base: string): boolean =>
	baseName(prop.name) === base;

/**
 * All `TYPE` tokens on a property, across repeated params and comma-joined
 * values, trimmed and non-empty. Order preserved; original case kept.
 */
export const getTypeTokens = (prop: IrProperty): ReadonlyArray<string> =>
	prop.parameters
		.filter((p) => p.name === "TYPE")
		.flatMap((p) => p.value.split(","))
		.map((t) => t.trim())
		.filter((t) => t !== "");

/** True when `prop` carries a `PREF` parameter (RFC 6350 §5.3 preference marker). */
export const isPreferred = (prop: IrProperty): boolean =>
	prop.parameters.some((p) => p.name === "PREF");

/** True when `prop`'s TYPE tokens include a case-insensitive `pref` (vCard 3.0 preference marker). */
export const hasPrefTypeToken = (prop: IrProperty): boolean =>
	getTypeTokens(prop).some((t) => t.toLowerCase() === "pref");

/** TYPE tokens with any case-insensitive `pref` removed. */
export const stripPrefToken = (
	tokens: ReadonlyArray<string>,
): ReadonlyArray<string> => tokens.filter((t) => t.toLowerCase() !== "pref");

/** Text of each field of a structured value, its values joined by `,`; an untyped (grouped) property's raw TEXT is split on `;` */
export const getFields = (
	prop: IrProperty | undefined,
): ReadonlyArray<string> =>
	prop?.value.type === "STRUCTURED"
		? prop.value.value.map((values) => values.join(","))
		: getText(prop).split(";");

/** A property's text, with a structured value's values joined by `,` and fields by `;` */
export const getJoinedText = (prop: IrProperty | undefined): string =>
	prop?.value.type === "STRUCTURED"
		? structuredText(prop.value.value)
		: getText(prop);

/** A structured value in the shape `prop` holds: fields when typed, joined raw TEXT when untyped (grouped) */
export const fieldsValueFor = (
	prop: IrProperty | undefined,
	fields: ReadonlyArray<ReadonlyArray<string>>,
): IrValue =>
	prop === undefined || prop.isKnown
		? { type: "STRUCTURED", value: fields }
		: { type: "TEXT", value: structuredText(fields) };

/** Text of a property when it is a TEXT/URI value; "" otherwise (or undefined). */
export const getText = (prop: IrProperty | undefined): string => {
	if (!prop) {
		return "";
	}
	return prop.value.type === "TEXT" || prop.value.type === "URI"
		? prop.value.value
		: "";
};
