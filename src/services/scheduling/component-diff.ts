// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Option } from "effect";
import {
	eventTimeOf,
	recurrenceKeyOf,
} from "#src/data/icalendar/occurrences.ts";
import type { IrComponent, IrProperty } from "#src/data/ir.ts";
import { irEquals } from "./ir-equal.ts";

/** A component's identity within its object: its name and RECURRENCE-ID, empty for the master */
export const identityOf = (c: IrComponent): string =>
	`${c.name}|${Option.getOrElse(
		Option.map(
			Option.flatMap(
				Option.fromNullishOr(
					c.properties.find((p) => p.name === "RECURRENCE-ID"),
				),
				eventTimeOf,
			),
			recurrenceKeyOf,
		),
		() => "",
	)}`;

/** The identity of the master of a series of `name` components */
export const masterIdentity = (name: string): string => `${name}|`;

// Sorted by name, keeping the order of repeated properties, so reordering alone is no change
const propertiesNamed = (
	c: IrComponent,
	names: ReadonlySet<string>,
): ReadonlyArray<IrProperty> =>
	c.properties
		.filter((p) => names.has(p.name))
		.toSorted((a, b) => a.name.localeCompare(b.name));

/** Whether any property named in `names` differs between two versions of a component */
export const changedIn = (
	before: IrComponent,
	after: IrComponent,
	names: ReadonlySet<string>,
): boolean =>
	!irEquals(propertiesNamed(before, names), propertiesNamed(after, names));
