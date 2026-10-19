// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { VNode } from "preact";
import type { SharePanelData } from "#src/http/ui/helpers/share-panel.ts";
import { eventCreateUrl } from "#src/http/ui/routes/item-urls.ts";
import {
	type EventFormData,
	emptyEventForm,
} from "#src/services/cal-edit/types.ts";
import { Button } from "../../components/button.tsx";
import { IconClose } from "../../components/icons.tsx";
import { SharePanel } from "../share-panel.tsx";
import { EventFormBody } from "./event-form.tsx";

// ---------------------------------------------------------------------------
// Calendar event dialogs (<dialog> + Invoker Commands API).
//
// Progressive enhancement: the New-event control is a
// `<button commandfor command="show-modal">` so the blank form opens with no
// JavaScript; FullCalendar instead calls `showModal()` after seeding the date
// fields. Editing loads the pre-filled form fragment (`EventEditPopoverForm`)
// into `#edit-event-popover-body` via HTMX and shows the dialog — the no-JS
// path stays the full edit page.
//
// Submits carry both `method`/`action` (no-JS full POST → redirect → reload)
// and `hx-post` (JS → 200 + HX-Trigger `shuriken:calendar-refresh`, which the
// calendar script uses to close the dialog and refetch without a reload).
// ---------------------------------------------------------------------------

export const NEW_EVENT_POPOVER_ID = "new-event-popover";
const EDIT_EVENT_POPOVER_ID = "edit-event-popover";
const EDIT_EVENT_POPOVER_BODY_ID = "edit-event-popover-body";

// Shared header: a title plus a native close button (command="request-close"
// needs no JS, and still gives an unsaved-edits confirm a chance to veto it via
// the dialog's cancelable `cancel` event). `type="button"` keeps it from
// submitting a surrounding form.
export const PopoverHeader = ({
	titleId,
	title,
	popoverId,
}: {
	titleId: string;
	title: string;
	popoverId: string;
}): VNode => (
	<div class="flex items-center justify-between gap-3">
		<h2 id={titleId} class="card-title">
			{title}
		</h2>
		<Button
			variant="ghost"
			size="sm"
			commandfor={popoverId}
			command="request-close"
			aria-label="Close"
		>
			<IconClose class="size-4" />
		</Button>
	</div>
);

// New-event popover: rendered once on the calendar page for the selected
// calendar. Blank form; the title field autofocuses when the popover shows.
export const NewEventPopover = ({
	collectionId,
	form = emptyEventForm,
}: {
	collectionId: string;
	form?: EventFormData;
}): VNode => {
	const action = eventCreateUrl(collectionId);
	return (
		<dialog
			id={NEW_EVENT_POPOVER_ID}
			aria-labelledby={`${NEW_EVENT_POPOVER_ID}-title`}
			class="event-popover"
		>
			<div class="event-popover-panel card card-pad">
				<PopoverHeader
					titleId={`${NEW_EVENT_POPOVER_ID}-title`}
					title="New event"
					popoverId={NEW_EVENT_POPOVER_ID}
				/>
				<form
					method="POST"
					action={action}
					hx-post={action}
					hx-swap="none"
					class="mt-4"
				>
					<EventFormBody form={form} idPrefix="new-" autofocus />
					<div class="flex flex-wrap gap-3 pt-5">
						<Button type="submit" variant="primary">
							Create event
						</Button>
						<Button commandfor={NEW_EVENT_POPOVER_ID} command="request-close">
							Cancel
						</Button>
					</div>
				</form>
			</div>
		</dialog>
	);
};

// Empty edit dialog container, rendered once on the calendar page. HTMX swaps
// the pre-filled `EventEditPopoverForm` fragment into the body on demand.
export const EditEventPopoverContainer = (): VNode => (
	<dialog
		id={EDIT_EVENT_POPOVER_ID}
		aria-labelledby={`${EDIT_EVENT_POPOVER_ID}-title`}
		class="event-popover"
	>
		<div
			id={EDIT_EVENT_POPOVER_BODY_ID}
			class="event-popover-panel card card-pad"
		/>
	</dialog>
);

// Fragment content for the edit popover body — the edit handler renders this
// (not the full page) when it sees the `HX-Request` header.
export const EventEditPopoverForm = ({
	title,
	form,
	action,
	deleteAction,
	sharePanel,
	ruleNote,
}: {
	title: string;
	form: EventFormData;
	action: string;
	deleteAction: string;
	sharePanel?: SharePanelData;
	ruleNote?: string;
}): VNode => (
	<>
		<PopoverHeader
			titleId={`${EDIT_EVENT_POPOVER_ID}-title`}
			title={title}
			popoverId={EDIT_EVENT_POPOVER_ID}
		/>
		<form
			method="POST"
			action={action}
			hx-post={action}
			hx-swap="none"
			class="mt-4"
		>
			<EventFormBody
				form={form}
				idPrefix="edit-"
				autofocus
				ruleNote={ruleNote}
			/>
			<div class="flex flex-wrap items-center gap-3 pt-5">
				<Button type="submit" variant="primary">
					Save changes
				</Button>
				<Button commandfor={EDIT_EVENT_POPOVER_ID} command="request-close">
					Cancel
				</Button>
				<Button
					type="submit"
					variant="danger"
					class="ml-auto"
					form={`${EDIT_EVENT_POPOVER_ID}-delete`}
				>
					Delete
				</Button>
			</div>
		</form>
		{/* Separate form so Delete never carries the edit fields. Associated with
		    the Delete button above via the `form` attribute (they cannot nest). */}
		<form
			id={`${EDIT_EVENT_POPOVER_ID}-delete`}
			method="POST"
			action={deleteAction}
			hx-post={deleteAction}
			hx-swap="none"
			data-confirm="Delete this event?"
			class="hidden"
		/>
		<div class="mt-4 border-line border-t pt-4">
			<SharePanel data={sharePanel} />
		</div>
	</>
);
