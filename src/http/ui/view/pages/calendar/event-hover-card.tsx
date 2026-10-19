// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Option } from "effect";
import type { VNode } from "preact";
import type { ItemDetail } from "#src/http/ui/helpers/item-detail.ts";
import { LinkButton } from "../../components/button.tsx";
import { Linkified } from "../../components/linkify.tsx";
import { RecurrenceLine } from "./item-sections.tsx";

// ---------------------------------------------------------------------------
// Calendar event hover card - a compact read-only preview shown on hover (see
// calendar.client.ts). A `popover="manual"` element, not a `<dialog>`: non-modal,
// so it appears without stealing focus, and it stays open while hovered so its
// links can be clicked. "Open" loads the full detail pane.
// ---------------------------------------------------------------------------

const EVENT_HOVER_CARD_ID = "event-hover-card";
const EVENT_HOVER_CARD_BODY_ID = "event-hover-card-body";

export const EventHoverCardContainer = (): VNode => (
	<div
		id={EVENT_HOVER_CARD_ID}
		popover="manual"
		role="tooltip"
		class="hover-card"
	>
		<div id={EVENT_HOVER_CARD_BODY_ID} class="hover-card-panel card card-pad" />
	</div>
);

export const EventHoverCard = ({
	detail,
	openHref,
}: {
	readonly detail: ItemDetail;
	/** The detail pane's URL; the no-JS standalone page shares it */
	readonly openHref: string;
}): VNode => (
	<>
		<div class="flex items-start justify-between gap-3">
			<h3 class="break-words font-semibold text-fg">
				{detail.title || "Event"}
			</h3>
			<LinkButton
				href={openHref}
				variant="ghost"
				size="sm"
				data-open-pane
				class="shrink-0"
			>
				Open
			</LinkButton>
		</div>
		{Option.match(detail.when, {
			onNone: () => null,
			onSome: (when) => <p class="mt-1 text-muted text-sm">{when}</p>,
		})}
		{Option.match(detail.recurrence, {
			onNone: () => null,
			onSome: (label) => <RecurrenceLine label={label} />,
		})}
		{detail.location !== "" && (
			<p class="mt-2 break-words text-fg text-sm">
				<Linkified text={detail.location} />
			</p>
		)}
		{detail.description !== "" && (
			<p class="mt-2 line-clamp-6 whitespace-pre-line break-words text-muted text-sm">
				<Linkified text={detail.description} />
			</p>
		)}
	</>
);
