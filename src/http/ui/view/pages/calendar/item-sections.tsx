// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Option } from "effect";
import type { VNode } from "preact";
import type {
	ItemDetail,
	ParticipationStatus,
	PersonView,
} from "#src/http/ui/helpers/item-detail.ts";
import { PaneSection } from "../../components/detail-pane.tsx";
import { Badge, type BadgeTone } from "../../components/display.tsx";
import { IconRepeat } from "../../components/icons.tsx";
import { Linkified } from "../../components/linkify.tsx";

const STATUS_BADGE: Readonly<
	Record<ParticipationStatus, { label: string; tone: BadgeTone }>
> = {
	accepted: { label: "Accepted", tone: "success" },
	declined: { label: "Declined", tone: "danger" },
	tentative: { label: "Maybe", tone: "warning" },
	"needs-action": { label: "No reply", tone: "neutral" },
	delegated: { label: "Delegated", tone: "neutral" },
};

/** "Repeats weekly" with the repeat icon */
export const RecurrenceLine = ({
	label,
}: {
	readonly label: string;
}): VNode => (
	<p class="flex items-center gap-1.5 text-muted text-sm">
		<IconRepeat class="size-3.5 shrink-0" />
		{label}
	</p>
);

const Person = ({ person }: { readonly person: PersonView }): VNode => {
	const badge = Option.map(person.status, (s) => STATUS_BADGE[s]);
	return (
		<li class="flex items-center gap-2">
			<div class="min-w-0 flex-1 text-sm">
				{person.name !== "" && (
					<span class="mr-1.5 text-fg">{person.name}</span>
				)}
				<a href={`mailto:${person.address}`} class="link break-words">
					{person.address}
				</a>
				{person.optional ? (
					<span class="ml-2 text-subtle text-xs">optional</span>
				) : null}
			</div>
			{Option.match(badge, {
				onNone: () => null,
				onSome: (b) => (
					<Badge tone={b.tone} class="shrink-0">
						{b.label}
					</Badge>
				),
			})}
		</li>
	);
};

/** Every populated section of an event or task, below its header */
export const ItemSections = ({
	detail,
}: {
	readonly detail: ItemDetail;
}): VNode => (
	<>
		{Option.isSome(detail.when) && (
			<PaneSection title="When">
				<p class="text-fg text-sm">{detail.when.value}</p>
				{Option.match(detail.recurrence, {
					onNone: () => null,
					onSome: (label) => <RecurrenceLine label={label} />,
				})}
				{detail.changedOccurrence ? (
					<p class="text-subtle text-xs">
						This occurrence was changed from the series.
					</p>
				) : null}
			</PaneSection>
		)}
		{detail.location !== "" && (
			<PaneSection title="Location">
				<p class="break-words text-fg text-sm">
					<Linkified text={detail.location} />
				</p>
			</PaneSection>
		)}
		{detail.description !== "" && (
			<PaneSection title="Description">
				<p class="whitespace-pre-wrap break-words text-fg text-sm">
					<Linkified text={detail.description} />
				</p>
			</PaneSection>
		)}
		{Option.match(detail.organizer, {
			onNone: () => null,
			onSome: (org) => (
				<PaneSection title="Organizer">
					<ul>
						<Person person={{ ...org, status: Option.none() }} />
					</ul>
				</PaneSection>
			),
		})}
		{detail.attendees.length > 0 && (
			<PaneSection title={`Attendees (${detail.attendees.length})`}>
				<ul class="space-y-1.5">
					{detail.attendees.map((a) => (
						<Person key={a.address} person={a} />
					))}
				</ul>
			</PaneSection>
		)}
		{detail.categories.length > 0 && (
			<PaneSection title="Categories">
				<div class="flex flex-wrap gap-1.5">
					{detail.categories.map((c) => (
						<Badge key={c}>{c}</Badge>
					))}
				</div>
			</PaneSection>
		)}
	</>
);
