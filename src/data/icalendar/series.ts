// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Option } from "effect";
import type { IrComponent } from "#src/data/ir.ts";

/** Component names that can form a recurring series */
export type SeriesComponentName = "VEVENT" | "VTODO";

/** A recurring series: the master component plus its RECURRENCE-ID overrides */
export interface Series {
	readonly master: Option.Option<IrComponent>;
	readonly overrides: ReadonlyArray<IrComponent>;
}

/** True when the component replaces one occurrence of a series */
export const isOverride = (component: IrComponent): boolean =>
	component.properties.some((p) => p.name === "RECURRENCE-ID");

/** Splits a VCALENDAR's components of one type into master and overrides */
export const seriesOf = (
	root: IrComponent,
	name: SeriesComponentName,
): Series => {
	const members = root.components.filter((c) => c.name === name);
	return {
		master: Option.fromNullishOr(members.find((c) => !isOverride(c))),
		overrides: members.filter(isOverride),
	};
};

/** The component an edit applies to: the master, else the first component (an invitation to a single occurrence has no master) */
export const editTargetOf = (
	root: IrComponent,
	name: SeriesComponentName,
): Option.Option<IrComponent> =>
	Option.orElse(seriesOf(root, name).master, () =>
		Option.fromNullishOr(root.components.find((c) => c.name === name)),
	);

/** Swaps one child component for another, keeping every sibling and root property */
export const replaceComponent = (
	root: IrComponent,
	from: IrComponent,
	to: IrComponent,
): IrComponent => ({
	...root,
	components: root.components.map((c) => (c === from ? to : c)),
});

/** Drops the given child components from the root */
export const removeComponents = (
	root: IrComponent,
	drop: ReadonlyArray<IrComponent>,
): IrComponent => ({
	...root,
	components: root.components.filter((c) => !drop.includes(c)),
});
