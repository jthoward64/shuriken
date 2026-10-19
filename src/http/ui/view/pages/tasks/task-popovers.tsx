// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { VNode } from "preact";
import { taskCreateUrl } from "#src/http/ui/routes/item-urls.ts";
import {
	emptyTaskForm,
	type TaskFormData,
} from "#src/services/task-edit/types.ts";
import { Button } from "../../components/button.tsx";
import { PopoverHeader } from "../calendar/event-popovers.tsx";
import { TaskFormBody } from "./form.tsx";

// Task dialogs, built like the event ones (calendar/event-popovers.tsx): New
// opens natively with `commandfor`, Edit loads its form over HTMX, and a write
// answers with HX-Trigger `shuriken:tasks-refresh`. Ids match tasks.client.ts

export const NEW_TASK_POPOVER_ID = "new-task-popover";
const EDIT_TASK_POPOVER_ID = "edit-task-popover";
const EDIT_TASK_POPOVER_BODY_ID = "edit-task-popover-body";

/** The New-task dialog for the selected calendar */
export const NewTaskPopover = ({
	collectionId,
}: {
	readonly collectionId: string;
}): VNode => {
	const action = taskCreateUrl(collectionId);
	return (
		<dialog
			id={NEW_TASK_POPOVER_ID}
			aria-labelledby={`${NEW_TASK_POPOVER_ID}-title`}
			class="event-popover"
		>
			<div class="event-popover-panel card card-pad">
				<PopoverHeader
					titleId={`${NEW_TASK_POPOVER_ID}-title`}
					title="New task"
					popoverId={NEW_TASK_POPOVER_ID}
				/>
				<form
					method="POST"
					action={action}
					hx-post={action}
					hx-swap="none"
					class="mt-4"
				>
					<TaskFormBody form={emptyTaskForm} idPrefix="new-task-" autofocus />
					<div class="flex flex-wrap gap-3 pt-5">
						<Button type="submit" variant="primary">
							Create task
						</Button>
						<Button commandfor={NEW_TASK_POPOVER_ID} command="request-close">
							Cancel
						</Button>
					</div>
				</form>
			</div>
		</dialog>
	);
};

/** Empty edit dialog, filled by an HTMX fragment on demand */
export const EditTaskPopoverContainer = (): VNode => (
	<dialog
		id={EDIT_TASK_POPOVER_ID}
		aria-labelledby={`${EDIT_TASK_POPOVER_ID}-title`}
		class="event-popover"
	>
		<div
			id={EDIT_TASK_POPOVER_BODY_ID}
			class="event-popover-panel card card-pad"
		/>
	</dialog>
);

/** The edit dialog's body, rendered by the edit handler for an HTMX request */
export const TaskEditPopoverForm = ({
	title,
	form,
	action,
	deleteAction,
	ruleNote,
}: {
	readonly title: string;
	readonly form: TaskFormData;
	readonly action: string;
	readonly deleteAction: string;
	readonly ruleNote?: string;
}): VNode => (
	<>
		<PopoverHeader
			titleId={`${EDIT_TASK_POPOVER_ID}-title`}
			title={title}
			popoverId={EDIT_TASK_POPOVER_ID}
		/>
		<form
			method="POST"
			action={action}
			hx-post={action}
			hx-swap="none"
			class="mt-4"
		>
			<TaskFormBody
				form={form}
				idPrefix="edit-task-"
				autofocus
				ruleNote={ruleNote}
			/>
			<div class="flex flex-wrap items-center gap-3 pt-5">
				<Button type="submit" variant="primary">
					Save changes
				</Button>
				<Button commandfor={EDIT_TASK_POPOVER_ID} command="request-close">
					Cancel
				</Button>
				<Button
					type="submit"
					variant="danger"
					class="ml-auto"
					form={`${EDIT_TASK_POPOVER_ID}-delete`}
				>
					Delete
				</Button>
			</div>
		</form>
		{/* A separate form so Delete never carries the edit fields */}
		<form
			id={`${EDIT_TASK_POPOVER_ID}-delete`}
			method="POST"
			action={deleteAction}
			hx-post={deleteAction}
			hx-swap="none"
			data-confirm="Delete this task?"
			class="hidden"
		/>
	</>
);
