// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Option } from "effect";
import type { VNode } from "preact";
import type { TaskDetail } from "#src/http/ui/helpers/item-detail.ts";
import {
	DetailRow,
	PaneFrame,
	PaneSection,
} from "../../components/detail-pane.tsx";
import { Badge } from "../../components/display.tsx";
import { type ItemCalendar, ItemHeader } from "../calendar/event-detail.tsx";
import { ItemSections } from "../calendar/item-sections.tsx";

/** Read-only task detail: a fragment in the pane, or the no-JS standalone page */
export const TaskDetailPane = ({
	detail,
	calendar,
	editHref,
	backHref,
	standalone = false,
}: {
	readonly detail: TaskDetail;
	readonly calendar: ItemCalendar;
	readonly editHref: Option.Option<string>;
	readonly backHref: string;
	readonly standalone?: boolean;
}): VNode => (
	<PaneFrame standalone={standalone} backHref={backHref}>
		<ItemHeader
			title={detail.title}
			fallbackTitle="Task"
			calendar={calendar}
			editHref={editHref}
			editAttr="data-edit-task"
		/>
		<PaneSection title="Progress">
			<DetailRow label="Status">
				<Badge
					tone={
						detail.completed ? "success" : detail.overdue ? "danger" : "neutral"
					}
				>
					{detail.statusLabel}
				</Badge>
			</DetailRow>
			{Option.match(detail.due, {
				onNone: () => null,
				onSome: (due) => (
					<DetailRow label="Due">
						<span class={detail.overdue ? "text-danger" : undefined}>
							{due}
						</span>
					</DetailRow>
				),
			})}
			{Option.match(detail.priority, {
				onNone: () => null,
				onSome: (p) => <DetailRow label="Priority">{p}</DetailRow>,
			})}
			{Option.match(detail.percentComplete, {
				onNone: () => null,
				onSome: (n) => <DetailRow label="Complete">{`${n}%`}</DetailRow>,
			})}
		</PaneSection>
		<ItemSections detail={detail} />
	</PaneFrame>
);
