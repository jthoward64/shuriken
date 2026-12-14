// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Option } from "effect";
import type { VNode } from "preact";
import type { ItemDetail } from "#src/http/ui/helpers/item-detail.ts";
import { LinkButton } from "../../components/button.tsx";
import { PaneFrame } from "../../components/detail-pane.tsx";
import { IconEdit } from "../../components/icons.tsx";
import { ItemSections } from "./item-sections.tsx";
import { Swatch } from "./view.tsx";

/** The calendar an item belongs to, as its header shows it */
export interface ItemCalendar {
	readonly name: string;
	readonly color: string;
}

/** Title, calendar and Edit button above an item's sections; shared with tasks */
export const ItemHeader = ({
	title,
	fallbackTitle,
	calendar,
	editHref,
	editAttr,
}: {
	readonly title: string;
	readonly fallbackTitle: string;
	readonly calendar: ItemCalendar;
	/** Absent when the viewer may not edit */
	readonly editHref: Option.Option<string>;
	/** The data attribute the page script hooks to open its edit dialog */
	readonly editAttr: "data-edit-event" | "data-edit-task";
}): VNode => (
	<div class="flex items-start gap-3">
		<div class="min-w-0 flex-1">
			<h2 class="text-fg text-lg font-semibold break-words">
				{title || fallbackTitle}
			</h2>
			<p class="text-muted mt-0.5 flex items-center gap-1.5 text-xs">
				<Swatch color={calendar.color} />
				{calendar.name}
			</p>
		</div>
		{Option.match(editHref, {
			onNone: () => null,
			onSome: (href) => (
				<LinkButton
					href={href}
					size="sm"
					class="shrink-0"
					data-pane-focus
					{...{ [editAttr]: true }}
				>
					<IconEdit class="size-4" />
					Edit
				</LinkButton>
			),
		})}
	</div>
);

/** Read-only event detail: a fragment in the pane, or the no-JS standalone page */
export const EventDetailPane = ({
	detail,
	calendar,
	editHref,
	backHref,
	standalone = false,
}: {
	readonly detail: ItemDetail;
	readonly calendar: ItemCalendar;
	readonly editHref: Option.Option<string>;
	readonly backHref: string;
	readonly standalone?: boolean;
}): VNode => (
	<PaneFrame standalone={standalone} backHref={backHref}>
		<ItemHeader
			title={detail.title}
			fallbackTitle="Event"
			calendar={calendar}
			editHref={editHref}
			editAttr="data-edit-event"
		/>
		<ItemSections detail={detail} />
	</PaneFrame>
);
