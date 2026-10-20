// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Option } from "effect";
import {
	type Occurrence,
	occurrenceAt,
	type RecurrenceKey,
} from "#src/data/icalendar/occurrences.ts";
import { deriveOverride } from "#src/data/icalendar/override.ts";
import type { ResolutionZone } from "#src/data/icalendar/resolve-floating.ts";
import { replaceComponent, seriesOf } from "#src/data/icalendar/series.ts";
import type { IrComponent } from "#src/data/ir.ts";
import { applyReplyToComponent } from "./sor-patch.ts";
import type { ReplyComponent } from "./types.ts";

// `from` answered in place, absent when the attendee is not on it
const answerIn = (
	root: IrComponent,
	from: IrComponent,
	rc: ReplyComponent,
): Option.Option<IrComponent> =>
	Option.map(applyReplyToComponent(from, rc.attendee, rc.reply), (to) =>
		replaceComponent(root, from, to),
	);

// A generated instance answered through a new override derived from the master
const answerAsNewOverride = (
	root: IrComponent,
	master: IrComponent,
	occurrence: Occurrence,
	rc: ReplyComponent,
): Option.Option<IrComponent> =>
	Option.map(
		applyReplyToComponent(
			deriveOverride(master, occurrence),
			rc.attendee,
			rc.reply,
		),
		(override) => ({ ...root, components: [...root.components, override] }),
	);

// The instance at `key`: its override, or the master's generated slot
const answerInstance = (
	root: IrComponent,
	rc: ReplyComponent,
	key: RecurrenceKey,
	zone: ResolutionZone,
): Option.Option<IrComponent> => {
	const { master } = seriesOf(root, rc.name);
	return Option.flatMap(occurrenceAt(root, rc.name, key, zone), (occurrence) =>
		occurrence.kind === "occurrence"
			? Option.flatMap(master, (m) =>
					answerAsNewOverride(root, m, occurrence, rc),
				)
			: answerIn(root, occurrence.component, rc),
	);
};

/**
 * The organizer's copy with one attendee's REPLY component applied (RFC 5546
 * §2.1.5, RFC 6638 §4.2): a reply without RECURRENCE-ID answers the master
 * only, one with it answers that instance. Absent when the instance is not one
 * of the series' or the attendee is not on it.
 */
export const applyReply = (
	root: IrComponent,
	rc: ReplyComponent,
	zone: ResolutionZone,
): Option.Option<IrComponent> =>
	Option.match(rc.recurrenceId, {
		onNone: () =>
			Option.flatMap(seriesOf(root, rc.name).master, (master) =>
				answerIn(root, master, rc),
			),
		onSome: (key) => answerInstance(root, rc, key, zone),
	});
