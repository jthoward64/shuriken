// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ComponentChildren, VNode } from "preact";
import { Button, LinkButton } from "./button.tsx";
import { IconChevronLeft } from "./icons.tsx";

// Ids shared with client/detail-pane.ts
export const DETAIL_PANE_ID = "detail-pane";
const DETAIL_PANE_BODY_ID = "detail-pane-body";

/** The pane shell, rendered once per page; `closeOn` names the HX-Trigger events that close it */
export const DetailPaneContainer = ({
	label,
	closeOn,
	children,
}: {
	readonly label: string;
	readonly closeOn: ReadonlyArray<string>;
	/** Shown before anything is selected */
	readonly children?: ComponentChildren;
}): VNode => (
	<dialog
		id={DETAIL_PANE_ID}
		popover="auto"
		aria-label={label}
		class="detail-pane"
		data-close-on={closeOn.join(" ")}
	>
		<div
			id={DETAIL_PANE_BODY_ID}
			class="detail-pane-panel card card-pad h-full"
		>
			{children}
		</div>
	</dialog>
);

/** Back control: a link to `backHref` on the standalone page; in the pane a mobile-only close, since desktop light-dismisses */
export const PaneBackBar = ({
	standalone,
	backHref,
}: {
	readonly standalone: boolean;
	readonly backHref: string;
}): VNode =>
	standalone ? (
		<div class="mb-3">
			<LinkButton href={backHref} variant="ghost" size="sm">
				<IconChevronLeft class="size-4" />
				Back
			</LinkButton>
		</div>
	) : (
		<div class="mb-3 lg:hidden">
			<Button
				variant="ghost"
				size="sm"
				popovertarget={DETAIL_PANE_ID}
				popovertargetaction="hide"
				aria-label="Close preview"
			>
				<IconChevronLeft class="size-4" />
				Back
			</Button>
		</div>
	);

/** Pane layout: back bar, then a scrolling body */
export const PaneFrame = ({
	standalone,
	backHref,
	children,
}: {
	readonly standalone: boolean;
	readonly backHref: string;
	readonly children: ComponentChildren;
}): VNode => (
	<div class="flex h-full min-h-0 flex-col">
		<PaneBackBar standalone={standalone} backHref={backHref} />
		<div class="min-h-0 flex-1 space-y-5 overflow-y-auto">{children}</div>
	</div>
);

/** A titled group; callers render it only when it has content */
export const PaneSection = ({
	title,
	children,
}: {
	readonly title: string;
	readonly children: ComponentChildren;
}): VNode => (
	<section class="space-y-1.5">
		<h3 class="font-semibold text-subtle text-xs uppercase tracking-wider">
			{title}
		</h3>
		{children}
	</section>
);

/** One label/value line */
export const DetailRow = ({
	label,
	children,
}: {
	readonly label: string;
	readonly children: ComponentChildren;
}): VNode => (
	<div class="flex items-baseline justify-between gap-3">
		<span class="shrink-0 text-muted text-sm">{label}</span>
		<span class="min-w-0 break-words text-right text-fg text-sm">
			{children}
		</span>
	</div>
);
