// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { VNode } from "preact";
import { taskUrls } from "#src/http/ui/routes/item-urls.ts";
import { Button } from "../../components/button.tsx";
import { DetailPaneContainer } from "../../components/detail-pane.tsx";
import {
	Badge,
	type BadgeTone,
	type Column,
	EmptyState,
	Table,
} from "../../components/display.tsx";
import { Checkbox } from "../../components/form/form.tsx";
import { IconRepeat } from "../../components/icons.tsx";
import { Breadcrumb, PageHeader } from "../../components/page-header.tsx";
import { Pagination } from "../../components/pagination.tsx";
import { AssetTags, TASKS_ASSETS } from "../../shell/assets.tsx";

import { SidebarShell } from "../sidebar-shell.tsx";
import {
	EditTaskPopoverContainer,
	NEW_TASK_POPOVER_ID,
	NewTaskPopover,
} from "./task-popovers.tsx";

// ---------------------------------------------------------------------------
// Tasks list page - one calendar's VTODOs in a table. A title opens the detail
// pane, Edit opens the edit dialog, and both fall back to pages without JS.
// ---------------------------------------------------------------------------

export interface CalendarOption {
	readonly id: string;
	readonly displayName: string;
	readonly selected: boolean;
	/** Owner's slug when shared with the caller; null when the caller owns it. */
	readonly ownerSlug: string | null;
	readonly writable: boolean;
}

export interface TaskRow {
	readonly id: string;
	readonly title: string;
	/** Human label, e.g. "Due Mon, Jan 5" or "No due date". */
	readonly dueLabel: string;
	readonly overdue: boolean;
	readonly status: string;
	readonly statusLabel: string;
	readonly completed: boolean;
	readonly priorityLabel: string | null;
	readonly recurring: boolean;
}

export interface TasksListPageProps {
	readonly calendars: ReadonlyArray<CalendarOption>;
	readonly selectedId: string;
	readonly selectedWritable: boolean;
	readonly hasCalendar: boolean;
	readonly showCompleted: boolean;
	readonly tasks: ReadonlyArray<TaskRow>;
	readonly page: number;
	readonly totalPages: number;
}

const listUrl = (
	selectedId: string,
	showCompleted: boolean,
	page = 1,
): string => {
	const params = new URLSearchParams();
	if (selectedId !== "") {
		params.set("calendar", selectedId);
	}
	if (showCompleted) {
		params.set("completed", "1");
	}
	if (page > 1) {
		params.set("page", String(page));
	}
	const qs = params.toString();
	return qs === "" ? "/ui/tasks" : `/ui/tasks?${qs}`;
};

const calendarHref = (id: string, showCompleted: boolean): string => {
	const params = new URLSearchParams();
	params.set("calendar", id);
	if (showCompleted) {
		params.set("completed", "1");
	}
	return `/ui/tasks?${params.toString()}`;
};

const CalendarList = ({
	calendars,
	showCompleted,
}: {
	calendars: ReadonlyArray<CalendarOption>;
	showCompleted: boolean;
}): VNode => (
	<div class="space-y-2">
		<h2 class="text-subtle px-1 text-xs font-semibold tracking-wider uppercase">
			Calendars
		</h2>
		<ul class="space-y-0.5">
			{calendars.map((c) => (
				<li key={c.id} class="flex items-center gap-1">
					<a
						href={calendarHref(c.id, showCompleted)}
						aria-current={c.selected ? "true" : undefined}
						class={`block min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-sm ${
							c.selected
								? "bg-surface-2 text-fg font-semibold"
								: "text-muted hover:bg-surface-2"
						}`}
					>
						{c.displayName}
					</a>
					{c.ownerSlug !== null && (
						<Badge class="shrink-0" title={`Shared by ${c.ownerSlug}`}>
							{c.ownerSlug}
						</Badge>
					)}
				</li>
			))}
		</ul>
	</div>
);

const statusTone = (row: TaskRow): BadgeTone => {
	if (row.completed) {
		return "success";
	}
	if (row.status !== "CANCELLED" && row.overdue) {
		return "danger";
	}
	return "neutral";
};

const StatusBadge = ({ row }: { row: TaskRow }): VNode => (
	<Badge tone={statusTone(row)}>{row.statusLabel}</Badge>
);

const taskColumns = (writable: boolean): ReadonlyArray<Column<TaskRow>> => [
	{
		header: "Done",
		headerHidden: true,
		shrink: true,
		cell: (t) => {
			const toggle = taskUrls(t.id).toggle;
			return (
				<form
					method="POST"
					action={toggle}
					hx-post={toggle}
					hx-swap="none"
					class="contents"
				>
					<button
						type="submit"
						disabled={!writable}
						aria-label={t.completed ? "Mark as not done" : "Mark as done"}
						class="border-line flex size-5 items-center justify-center rounded-sm border text-xs disabled:opacity-40"
					>
						{t.completed ? "✓" : ""}
					</button>
				</form>
			);
		},
	},
	{
		header: "Title",
		cell: (t) => (
			// Without JS the detail page opens in a new tab; with JS it opens in the pane
			<a
				href={taskUrls(t.id).preview()}
				target="_blank"
				rel="noopener"
				data-open-pane
				class={`inline-flex items-center gap-1.5 hover:underline ${t.completed ? "text-muted line-through" : "text-fg"}`}
			>
				{t.recurring ? (
					<IconRepeat
						class="text-subtle size-3.5 shrink-0"
						aria-label="Repeats"
					/>
				) : null}
				{t.title}
			</a>
		),
	},
	{
		header: "Due",
		cell: (t) => (
			<span class={t.overdue ? "text-danger" : "text-muted"}>{t.dueLabel}</span>
		),
	},
	{
		header: "Priority",
		cell: (t) => <span class="text-muted">{t.priorityLabel ?? "-"}</span>,
	},
	{ header: "Status", cell: (t) => <StatusBadge row={t} /> },
	{
		header: "",
		align: "right",
		shrink: true,
		cell: (t) =>
			writable ? (
				<a href={taskUrls(t.id).edit} data-edit-task class="link">
					Edit
				</a>
			) : null,
	},
];

export const TasksListPage = ({
	calendars,
	selectedId,
	selectedWritable,
	hasCalendar,
	showCompleted,
	tasks,
	page,
	totalPages,
}: TasksListPageProps): VNode => {
	if (!hasCalendar) {
		return (
			<div class="space-y-4">
				<PageHeader title="Tasks" />
				<EmptyState
					title="No calendar available."
					description="Create one from your profile."
				/>
			</div>
		);
	}

	return (
		<SidebarShell
			label="Calendars"
			padContent
			top={<CalendarList calendars={calendars} showCompleted={showCompleted} />}
			bottom={null}
		>
			<div>
				<Breadcrumb items={[{ label: "Tasks" }]} />
				<PageHeader
					title="Tasks"
					actions={
						selectedWritable && (
							<Button
								variant="primary"
								commandfor={NEW_TASK_POPOVER_ID}
								command="show-modal"
							>
								New task
							</Button>
						)
					}
				/>
			</div>

			<form method="GET" action="/ui/tasks" class="flex items-center gap-2">
				<input type="hidden" name="calendar" value={selectedId} />
				<Checkbox
					id="show-completed"
					label="Show completed"
					name="completed"
					value="1"
					checked={showCompleted}
				/>
				<Button type="submit" size="sm">
					Apply
				</Button>
			</form>

			{/* Re-fetched in place after any write */}
			<div
				id="task-list"
				class="space-y-4"
				hx-get={listUrl(selectedId, showCompleted, page)}
				hx-trigger="shuriken:tasks-refresh from:body"
				hx-select="#task-list"
				hx-swap="outerHTML"
			>
				<Table
					columns={taskColumns(selectedWritable)}
					rows={tasks}
					getKey={(t) => t.id}
					empty={<EmptyState title="No tasks here." />}
				/>

				<Pagination
					label="Tasks pages"
					page={page}
					totalPages={totalPages}
					hrefFor={(n) => listUrl(selectedId, showCompleted, n)}
				/>
			</div>

			<AssetTags assets={TASKS_ASSETS} />
			{selectedWritable ? <NewTaskPopover collectionId={selectedId} /> : null}
			<EditTaskPopoverContainer />
			<DetailPaneContainer
				label="Task details"
				closeOn={["shuriken:tasks-refresh"]}
			/>
		</SidebarShell>
	);
};
