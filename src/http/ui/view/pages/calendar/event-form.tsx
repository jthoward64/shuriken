// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { VNode } from "preact";
import type { SharePanelData } from "#src/http/ui/helpers/share-panel.ts";
import type { EventFormData } from "#src/services/cal-edit/types.ts";
import { Button, LinkButton } from "../../components/button.tsx";
import { TagCombobox } from "../../components/controls/tag-combobox.tsx";
import { Card } from "../../components/display.tsx";
import { Field, Textarea, TextInput } from "../../components/form/form.tsx";
import { Breadcrumb, PageHeader } from "../../components/page-header.tsx";
import { SharePanel } from "../share-panel.tsx";
import {
	EventWhenFields,
	FormSection,
	RepeatFields,
} from "./form-sections.tsx";

// ---------------------------------------------------------------------------
// Event create/edit form.
//
// `EventFormBody` is the shared field set (title, times, location, …). It is
// reused verbatim by the standalone edit page (`EventFormPage` below), the
// New-event popover on the calendar page, and the Edit-event popover fragment.
// Because several instances can coexist in one document (new + edit popovers),
// every `id`/`for` is namespaced with `idPrefix`; `name` attributes stay bare
// so the server parses them identically regardless of instance.
// ---------------------------------------------------------------------------

export interface EventFormBodyProps {
	readonly form: EventFormData;
	/** Namespace for field ids so multiple instances coexist (e.g. "new-"). */
	readonly idPrefix?: string;
	/** Focus the title on render (popovers focus their first field on show). */
	readonly autofocus?: boolean;
	/** Describes a stored repeat pattern with parts the form cannot edit */
	readonly ruleNote?: string;
}

/** Splits a CSV field into tags */
const csvTags = (csv: string): ReadonlyArray<string> =>
	csv
		.split(",")
		.map((t) => t.trim())
		.filter((t) => t !== "");

export const EventFormBody = ({
	form,
	idPrefix = "",
	autofocus = false,
	ruleNote,
}: EventFormBodyProps): VNode => {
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

			<EventWhenFields idPrefix={idPrefix} form={form} />

			<RepeatFields idPrefix={idPrefix} form={form} ruleNote={ruleNote} />

			<Field for={id("location")} label="Location">
				<TextInput id={id("location")} name="location" value={form.location} />
			</Field>

			<Field for={id("description")} label="Description">
				<Textarea
					id={id("description")}
					name="description"
					value={form.description}
				/>
			</Field>

			<FormSection title="People" open={form.attendees.length > 0}>
				<Field
					for={id("attendeesCsv")}
					label="Attendees"
					hint="Attendees on other servers get an email invitation when the event is saved or cancelled."
				>
					<TagCombobox
						id={id("attendeesCsv")}
						name="attendeesCsv"
						value={form.attendees}
						endpoint="/ui/contacts/email-options"
						validate="email"
						allowCustom
						placeholder="Add people by name or email"
					/>
				</Field>
				<Field
					for={id("organizer")}
					label="Organizer"
					hint="Leave blank to organize it yourself."
				>
					<TextInput
						type="email"
						id={id("organizer")}
						name="organizer"
						value={form.organizer}
					/>
				</Field>
			</FormSection>

			<FormSection title="More" open={form.categoriesCsv !== ""}>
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

export interface EventFormPageProps {
	readonly mode: "new" | "edit";
	readonly title: string;
	readonly form: EventFormData;
	/** Submit target (create or update). */
	readonly action: string;
	/** Delete target — only used in edit mode. */
	readonly deleteAction?: string;
	readonly backHref: string;
	/** Undefined in "new" mode (nothing to share until the event exists). */
	readonly sharePanel?: SharePanelData;
	readonly ruleNote?: string;
}

// Standalone page — the no-JS path for editing an event (and the fallback if
// the Popover API is unavailable). JS users see the same fields inside a
// popover on the calendar page instead.
export const EventFormPage = ({
	mode,
	title,
	form,
	action,
	deleteAction,
	backHref,
	sharePanel,
	ruleNote,
}: EventFormPageProps): VNode => (
	<div class="mx-auto max-w-2xl space-y-6">
		<div>
			<Breadcrumb
				items={[{ label: "Calendar", href: backHref }, { label: title }]}
			/>
			<PageHeader title={title} />
		</div>

		<Card>
			<form method="POST" action={action}>
				<EventFormBody form={form} idPrefix="edit-" ruleNote={ruleNote} />
				<div class="flex flex-wrap gap-3 pt-5">
					<Button type="submit" variant="primary">
						{mode === "edit" ? "Save changes" : "Create event"}
					</Button>
					<LinkButton href={backHref}>Cancel</LinkButton>
				</div>
			</form>
		</Card>

		{mode === "edit" && sharePanel && <SharePanel data={sharePanel} />}

		{mode === "edit" && deleteAction && (
			<Card>
				<form
					method="POST"
					action={deleteAction}
					data-confirm="Delete this event?"
				>
					<h2 class="text-danger mb-2 text-sm font-semibold">Danger zone</h2>
					<Button type="submit" variant="danger">
						Delete event
					</Button>
				</form>
			</Card>
		)}
	</div>
);
