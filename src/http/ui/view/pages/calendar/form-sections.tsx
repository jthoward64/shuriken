// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ComponentChildren, VNode } from "preact";
import {
	eventWhenInputs,
	taskWhenInputs,
} from "#src/http/ui/helpers/when-inputs.ts";
import type { RecurrenceFields } from "#src/services/cal-edit/ical-form.ts";
import type { RecurrenceFreq } from "#src/services/cal-edit/types.ts";
import {
	DateField,
	DateRangeField,
} from "../../components/controls/date-picker.tsx";
import { Checkbox, Field, TextInput } from "../../components/form/form.tsx";
import { Select } from "../../components/form/select.tsx";

// Edit-form sections shared by events and tasks. The time and repeat sections each carry inputs for every choice, and CSS (`.when-fields`, `.repeat-fields` in input.css) shows the ones the all-day box and the "Ends" select pick, with or without JS

/** A collapsible group of less-used fields */
export const FormSection = ({
	title,
	open,
	children,
}: {
	readonly title: string;
	readonly open: boolean;
	readonly children: ComponentChildren;
}): VNode => (
	<details class="border-line rounded-sm border" open={open}>
		<summary class="text-fg cursor-pointer px-4 py-2.5 text-sm font-semibold">
			{title}
		</summary>
		<div class="border-line space-y-4 border-t p-4">{children}</div>
	</details>
);

/** The note under a time input, naming the zone the stored times are written in */
export const zoneNoteFor = (timeZone: string): string | undefined =>
	timeZone === "" ? undefined : `Times in ${timeZone}.`;

/** Event start and end: a timed range and an all-day range, one shown at a time */
export const EventWhenFields = ({
	idPrefix,
	form,
}: {
	readonly idPrefix: string;
	readonly form: {
		readonly allDay: boolean;
		readonly start: string;
		readonly end: string;
		readonly timeZone: string;
	};
}): VNode => {
	const inputs = eventWhenInputs(form);
	return (
		<div class="when-fields space-y-3">
			<Checkbox
				id={`${idPrefix}allDay`}
				label="All day"
				name="allDay"
				checked={form.allDay}
			/>
			<div data-when="timed">
				<DateRangeField
					id={`${idPrefix}when`}
					startName="start"
					endName="end"
					startValue={inputs.start}
					endValue={inputs.end}
					mode="datetime"
					presets={[]}
					startLabel="Starts"
					endLabel="Ends"
					zoneNote={zoneNoteFor(form.timeZone)}
				/>
			</div>
			<div data-when="all-day">
				<DateRangeField
					id={`${idPrefix}when-date`}
					startName="startDate"
					endName="endDate"
					startValue={inputs.startDate}
					endValue={inputs.endDate}
					presets={[]}
					startLabel="First day"
					endLabel="Last day"
				/>
			</div>
		</div>
	);
};

/** Task start and due: two optional points, timed or all-day */
export const TaskWhenFields = ({
	idPrefix,
	form,
}: {
	readonly idPrefix: string;
	readonly form: {
		readonly allDay: boolean;
		readonly start: string;
		readonly due: string;
		readonly timeZone: string;
	};
}): VNode => {
	const inputs = taskWhenInputs(form);
	const id = (name: string) => `${idPrefix}${name}`;
	const note = zoneNoteFor(form.timeZone);
	return (
		<div class="when-fields space-y-3">
			<Checkbox
				id={id("allDay")}
				label="All day"
				name="allDay"
				checked={form.allDay}
			/>
			<div data-when="timed" class="grid grid-cols-1 gap-4 md:grid-cols-2">
				<Field for={id("start")} label="Starts">
					<DateField
						id={id("start")}
						name="start"
						value={inputs.start}
						mode="datetime"
						zoneNote={note}
					/>
				</Field>
				<Field for={id("due")} label="Due">
					<DateField
						id={id("due")}
						name="due"
						value={inputs.due}
						mode="datetime"
						zoneNote={note}
					/>
				</Field>
			</div>
			<div data-when="all-day" class="grid grid-cols-1 gap-4 md:grid-cols-2">
				<Field for={id("startDate")} label="Starts">
					<DateField
						id={id("startDate")}
						name="startDate"
						value={inputs.startDate}
					/>
				</Field>
				<Field for={id("dueDate")} label="Due">
					<DateField id={id("dueDate")} name="dueDate" value={inputs.dueDate} />
				</Field>
			</div>
		</div>
	);
};

const FREQ_OPTIONS: ReadonlyArray<{ value: RecurrenceFreq; label: string }> = [
	{ value: "", label: "Does not repeat" },
	{ value: "DAILY", label: "Daily" },
	{ value: "WEEKLY", label: "Weekly" },
	{ value: "MONTHLY", label: "Monthly" },
	{ value: "YEARLY", label: "Yearly" },
];

export type RecurrenceEnds = "never" | "count" | "until";

const ENDS_OPTIONS: ReadonlyArray<{ value: RecurrenceEnds; label: string }> = [
	{ value: "never", label: "Never" },
	{ value: "count", label: "After a number of times" },
	{ value: "until", label: "On a date" },
];

/** Which "Ends" choice a stored pattern shows as */
export const recurrenceEndsOf = (form: RecurrenceFields): RecurrenceEnds =>
	form.recurrenceCount !== ""
		? "count"
		: form.recurrenceUntil !== ""
			? "until"
			: "never";

/** Frequency, then how the series ends; `ruleNote` describes stored rule parts the form cannot edit */
export const RepeatFields = ({
	idPrefix,
	form,
	ruleNote,
}: {
	readonly idPrefix: string;
	readonly form: RecurrenceFields;
	readonly ruleNote?: string;
}): VNode => {
	const id = (name: string) => `${idPrefix}${name}`;
	return (
		<div class="repeat-fields space-y-3">
			<Field
				for={id("recurrenceFreq")}
				label="Repeat"
				hint={
					ruleNote === undefined
						? undefined
						: `${ruleNote}. Details the form does not show are kept.`
				}
			>
				<Select
					id={id("recurrenceFreq")}
					name="recurrenceFreq"
					options={FREQ_OPTIONS}
					value={form.recurrenceFreq}
				/>
			</Field>
			<div data-repeat="ends" class="grid grid-cols-1 gap-3 md:grid-cols-2">
				<Field for={id("recurrenceEnds")} label="Ends">
					<Select
						id={id("recurrenceEnds")}
						name="recurrenceEnds"
						options={ENDS_OPTIONS}
						value={recurrenceEndsOf(form)}
					/>
				</Field>
				<div data-ends="count">
					<Field for={id("recurrenceCount")} label="Times">
						<TextInput
							type="number"
							min={1}
							id={id("recurrenceCount")}
							name="recurrenceCount"
							value={form.recurrenceCount}
						/>
					</Field>
				</div>
				<div data-ends="until">
					<Field for={id("recurrenceUntil")} label="Last date">
						<DateField
							id={id("recurrenceUntil")}
							name="recurrenceUntil"
							value={form.recurrenceUntil}
						/>
					</Field>
				</div>
			</div>
		</div>
	);
};
