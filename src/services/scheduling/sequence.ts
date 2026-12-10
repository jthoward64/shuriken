// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Option } from "effect";
import type { IrComponent, IrDocument } from "#src/data/ir.ts";
import { changedIn, identityOf, masterIdentity } from "./component-diff.ts";
import { isSchedulable } from "./itip-extract.ts";

/** Properties whose change by the organizer MUST raise SEQUENCE (RFC 5546 §2.1.4) */
const SIGNIFICANT: ReadonlySet<string> = new Set([
	"DTSTART",
	"DTEND",
	"DURATION",
	"DUE",
	"RRULE",
	"RDATE",
	"EXDATE",
	"STATUS",
]);

const sequenceOf = (c: IrComponent): number => {
	const p = c.properties.find((pp) => pp.name === "SEQUENCE");
	return p?.value.type === "INTEGER" ? p.value.value : 0;
};

const withSequence = (c: IrComponent, sequence: number): IrComponent => ({
	...c,
	properties: [
		...c.properties.filter((p) => p.name !== "SEQUENCE"),
		{
			name: "SEQUENCE",
			parameters: [],
			value: { type: "INTEGER", value: sequence },
			isKnown: true,
		},
	],
});

/** The SEQUENCE a component of the organizer's new version needs, when the writer left it too low */
const requiredSequence = (
	next: IrComponent,
	previous: ReadonlyMap<string, IrComponent>,
): Option.Option<number> => {
	const before = previous.get(identityOf(next));
	if (before !== undefined) {
		return changedIn(before, next, SIGNIFICANT) &&
			sequenceOf(next) <= sequenceOf(before)
			? Option.some(sequenceOf(before) + 1)
			: Option.none();
	}
	// A new override of an existing series reschedules that instance
	const master = previous.get(masterIdentity(next.name));
	return master !== undefined && sequenceOf(next) <= sequenceOf(master)
		? Option.some(sequenceOf(master) + 1)
		: Option.none();
};

/**
 * The organizer's new version with SEQUENCE raised on every component whose
 * significant properties changed while its SEQUENCE did not (RFC 5546 §2.1.4);
 * `next` itself when nothing needed raising.
 */
export const reviseSequences = (
	prev: IrDocument,
	next: IrDocument,
): IrDocument => {
	const previous = new Map(
		prev.root.components.filter(isSchedulable).map((c) => [identityOf(c), c]),
	);
	const components = next.root.components.map((c) =>
		isSchedulable(c)
			? Option.match(requiredSequence(c, previous), {
					onNone: () => c,
					onSome: (sequence) => withSequence(c, sequence),
				})
			: c,
	);
	return components.every((c, i) => c === next.root.components[i])
		? next
		: { ...next, root: { ...next.root, components } };
};
