// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { VNode } from "preact";
import type {
	TaskFormData,
	TaskStatus,
} from "#src/services/task-edit/types.ts";
import { Button, LinkButton } from "../../components/button.tsx";
import { TagCombobox } from "../../components/controls/tag-combobox.tsx";
import { Card } from "../../components/display.tsx";
import { Field, Textarea, TextInput } from "../../components/form/form.tsx";
import { Select } from "../../components/form/select.tsx";
import { Breadcrumb, PageHeader } from "../../components/page-header.tsx";
import {
	FormSection,
	RepeatFields,
	TaskWhenFields,
} from "../calendar/form-sections.tsx";

// ---------------------------------------------------------------------------
// Task create/edit form. Shares its time, repeat and collapsible sections with
// the event form (calendar/form-sections.tsx); VTODO's status, priority and
// percent-complete sit beside the title, and tasks have no attendees.
// ---------------------------------------------------------------------------

const STATUS_OPTIONS: ReadonlyArray<{ value: TaskStatus; label: string }> = [
	{ value: "", label: "Not set" },
	{ value: "NEEDS-ACTION", label: "Needs action" },
	{ value: "IN-PROCESS", label: "In progress" },
	{ value: "COMPLETED", label: "Completed" },
	{ value: "CANCELLED", label: "Cancelled" },
];

const csvTags = (csv: string): ReadonlyArray<string> =>
	csv
		.split(",")
		.map((t) => t.trim())
		.filter((t) => t !== "");

export interface TaskFormBodyProps {
	readonly form: TaskFormData;
	/** Namespace for field ids so several instances coexist (e.g. "new-task-") */
	readonly idPrefix?: string;
	readonly autofocus?: boolean;
	/** Describes a stored repeat pattern with parts the form cannot edit */
	readonly ruleNote?: string;
}

export const TaskFormBody = ({
	form,
	idPrefix = "",
	autofocus = false,
	ruleNote,
}: TaskFormBodyProps): VNode => {
	const id = (name: string) => `${idPrefix}${name}`;
	return (
		<div class="space-y-5">
			<Field for={id("summary")} label="Title" required>
				<TextInput
					required
					autofocus={autofocus}
					id={id("summary")}
					name="summary"
					value={form.summary}
				/>
			</Field>

			<div class="grid grid-cols-1 gap-4 md:grid-cols-3">
				<Field for={id("status")} label="Status">
					<Select
						id={id("status")}
						name="status"
						options={STATUS_OPTIONS}
						value={form.status}
					/>
				</Field>
				<Field
					for={id("priority")}
					label="Priority"
					hint="1 is highest, 9 lowest"
				>
					<TextInput
						type="number"
						min={0}
						max={9}
						id={id("priority")}
						name="priority"
						value={form.priority}
					/>
				</Field>
				<Field for={id("percentComplete")} label="Percent complete">
					<TextInput
						type="number"
						min={0}
						max={100}
						id={id("percentComplete")}
						name="percentComplete"
						value={form.percentComplete}
					/>
				</Field>
			</div>

			<TaskWhenFields idPrefix={idPrefix} form={form} />

			<RepeatFields idPrefix={idPrefix} form={form} ruleNote={ruleNote} />

			<Field for={id("description")} label="Description">
				<Textarea
					id={id("description")}
					name="description"
					value={form.description}
				/>
			</Field>

			<FormSection
				title="More"
				open={form.location !== "" || form.categoriesCsv !== ""}
			>
				<Field for={id("location")} label="Location">
					<TextInput
						id={id("location")}
						name="location"
						value={form.location}
					/>
				</Field>
				<Field for={id("categoriesCsv")} label="Categories">
					<TagCombobox
						id={id("categoriesCsv")}
						name="categoriesCsv"
						value={csvTags(form.categoriesCsv)}
						allowCustom
						placeholder="Add categories"
					/>
				</Field>
			</FormSection>
		</div>
	);
};

export interface TaskFormPageProps {
	readonly mode: "new" | "edit";
	readonly title: string;
	readonly form: TaskFormData;
	/** Submit target (create or update). */
	readonly action: string;
	/** Delete target, only used in edit mode */
	readonly deleteAction?: string;
	readonly backHref: string;
	readonly ruleNote?: string;
}

// Standalone page: the no-JS path for creating and editing a task
export const TaskFormPage = ({
	mode,
	title,
	form,
	action,
	deleteAction,
	backHref,
	ruleNote,
}: TaskFormPageProps): VNode => (
	<div class="mx-auto max-w-2xl space-y-6">
		<div>
			<Breadcrumb
				items={[{ label: "Tasks", href: backHref }, { label: title }]}
			/>
			<PageHeader title={title} />
		</div>

		<Card>
			<form method="POST" action={action}>
				<TaskFormBody form={form} autofocus ruleNote={ruleNote} />
				<div class="flex flex-wrap gap-3 pt-5">
					<Button type="submit" variant="primary">
						{mode === "edit" ? "Save changes" : "Create task"}
					</Button>
					<LinkButton href={backHref}>Cancel</LinkButton>
				</div>
			</form>
		</Card>

		{mode === "edit" && deleteAction && (
			<Card>
				<form
					method="POST"
					action={deleteAction}
					data-confirm="Delete this task?"
				>
					<h2 class="mb-2 font-semibold text-danger text-sm">Danger zone</h2>
					<Button type="submit" variant="danger">
						Delete task
					</Button>
				</form>
			</Card>
		)}
	</div>
);
