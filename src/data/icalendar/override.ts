// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Match, Option } from "effect";
import type { IrComponent, IrProperty, IrValue } from "#src/data/ir.ts";
import {
	coerceTo,
	type EventTime,
	eventTimeOf,
	type Occurrence,
} from "./occurrences.ts";

// Recurrence properties a single-instance override does not inherit (RFC 5545 §3.8.4.4)
const NOT_INHERITED = new Set([
	"RRULE",
	"RDATE",
	"EXDATE",
	"EXRULE",
	"RECURRENCE-ID",
]);

const irValueOf = (t: EventTime): IrValue =>
	Match.value(t).pipe(
		Match.withReturnType<IrValue>(),
		Match.discriminatorsExhaustive("kind")({
			date: (d) => ({ type: "DATE", value: d.value }),
			floating: (f) => ({ type: "PLAIN_DATE_TIME", value: f.value }),
			zoned: (z) => ({ type: "DATE_TIME", value: z.value }),
		}),
	);

// `prop` holding `t`, written in the form and zone `prop` already uses
const atTime = (prop: IrProperty, t: EventTime): IrProperty =>
	Option.match(eventTimeOf(prop), {
		onNone: () => prop,
		onSome: (like) => ({ ...prop, value: irValueOf(coerceTo(t, like)) }),
	});

/** An override for one generated occurrence of `master`: its fields, at the occurrence's time, with a RECURRENCE-ID in DTSTART's form */
export const deriveOverride = (
	master: IrComponent,
	occurrence: Occurrence,
): IrComponent => ({
	...master,
	properties: master.properties.flatMap((p): ReadonlyArray<IrProperty> => {
		if (NOT_INHERITED.has(p.name)) {
			return [];
		}
		if (p.name === "DTSTART") {
			const start = atTime(p, occurrence.start);
			return [start, { ...start, name: "RECURRENCE-ID" }];
		}
		if (p.name === "DTEND" || p.name === "DUE") {
			return [
				Option.match(occurrence.end, {
					onNone: () => p,
					onSome: (end) => atTime(p, end),
				}),
			];
		}
		return [p];
	}),
});
