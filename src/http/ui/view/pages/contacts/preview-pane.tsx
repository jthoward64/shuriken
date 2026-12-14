// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// biome-ignore-all lint/suspicious/noArrayIndexKey: these repeated vCard properties have no id, and the markup is rendered once server-side with nothing to reconcile
import type { VNode } from "preact";
import { photoSrcFor } from "#src/http/ui/helpers/contact-photo.ts";
import type {
	ContactAddress,
	ContactFormData,
	ContactServiceValue,
	ContactTypedValue,
} from "#src/services/card-edit/types.ts";
import { LinkButton } from "../../components/button.tsx";
import {
	DetailPaneContainer,
	DetailRow,
	PaneFrame,
	PaneSection,
} from "../../components/detail-pane.tsx";
import { Badge } from "../../components/display.tsx";
import { IconEdit } from "../../components/icons.tsx";
import { RelationList, type ResolvedRelation } from "./relations.tsx";

// ---------------------------------------------------------------------------
// Contact preview pane — a read-only view of every populated contact field.
//
// Rendered three ways by contactsPreviewHandler:
//   - as a fragment swapped into the shared detail pane on a row click;
//   - as a full standalone page (the no-JS "open in new tab" fallback).
// The compact hover card (hover-card.tsx) is a separate, smaller preview.
//
// Strictly read-only: it renders no named form inputs, so it never pollutes
// the `closest("form")` queries the mounted New/Edit forms rely on.
// ---------------------------------------------------------------------------

// Preference is the single canonical `preferred` flag (parse-vcard folds any
// legacy `TYPE=pref` into it and strips the token), so `types` never carries `pref`.
const typeLabels = (types: ReadonlyArray<string>): string => types.join(", ");

const PreferredBadge = (): VNode => (
	<Badge tone="brand" class="shrink-0">
		Preferred
	</Badge>
);

const TypedValueList = ({
	values,
	href,
}: {
	values: ReadonlyArray<ContactTypedValue>;
	/** Build an href (mailto:/tel:) for the value, or omit for plain text. */
	href?: (value: string) => string;
}): VNode => (
	<ul class="space-y-1.5">
		{values.map((v, i) => {
			const labels =
				[typeLabels(v.types), v.label ?? ""].find((s) => s !== "") ?? "";
			return (
				<li key={`${v.value}-${i}`} class="flex items-center gap-2">
					<div class="min-w-0 flex-1">
						{href ? (
							<a href={href(v.value)} class="link text-sm break-words">
								{v.value}
							</a>
						) : (
							<span class="text-fg text-sm break-words">{v.value}</span>
						)}
						{labels !== "" && (
							<span class="text-subtle ml-2 text-xs">{labels}</span>
						)}
					</div>
					{v.preferred ? <PreferredBadge /> : null}
				</li>
			);
		})}
	</ul>
);

const AddressList = ({
	addresses,
}: {
	addresses: ReadonlyArray<ContactAddress>;
}): VNode => (
	<ul class="space-y-2">
		{addresses.map((a, i) => {
			const lines = [
				a.poBox,
				a.extended,
				a.street,
				[a.locality, a.region, a.postalCode].filter((s) => s !== "").join(" "),
				a.country,
			].filter((s) => s.trim() !== "");
			const labels =
				[typeLabels(a.types), a.label ?? ""].find((s) => s !== "") ?? "";
			return (
				<li key={i} class="flex items-start gap-2">
					<address class="text-fg min-w-0 flex-1 text-sm not-italic">
						{lines.map((line, j) => (
							<div key={j} class="break-words">
								{line}
							</div>
						))}
						{labels !== "" && <div class="text-subtle text-xs">{labels}</div>}
					</address>
					{a.preferred ? <PreferredBadge /> : null}
				</li>
			);
		})}
	</ul>
);

const ServiceList = ({
	values,
}: {
	values: ReadonlyArray<ContactServiceValue>;
}): VNode => (
	<ul class="space-y-1.5">
		{values.map((v, i) => (
			<li key={`${v.value}-${i}`} class="flex items-baseline gap-2 text-sm">
				{v.service !== "" && (
					<span class="text-muted shrink-0">{v.service}</span>
				)}
				<span class="text-fg min-w-0 break-words">{v.value}</span>
			</li>
		))}
	</ul>
);

// The structured-name line, shown only when it adds detail beyond FN.
const fullName = (form: ContactFormData): string =>
	[form.prefix, form.givenName, form.middleName, form.familyName, form.suffix]
		.map((s) => s.trim())
		.filter((s) => s !== "")
		.join(" ");

interface DetailEntry {
	readonly label: string;
	readonly value: string;
}

// Ways to reach the contact, each section shown only when it has values
const ContactMethods = ({ form }: { form: ContactFormData }): VNode => (
	<>
		{form.emails.length > 0 && (
			<PaneSection title="Email">
				<TypedValueList values={form.emails} href={(v) => `mailto:${v}`} />
			</PaneSection>
		)}
		{form.tels.length > 0 && (
			<PaneSection title="Phone">
				<TypedValueList values={form.tels} href={(v) => `tel:${v}`} />
			</PaneSection>
		)}
		{form.addresses.length > 0 && (
			<PaneSection title="Address">
				<AddressList addresses={form.addresses} />
			</PaneSection>
		)}
		{form.urls.length > 0 && (
			<PaneSection title="Websites">
				<ul class="space-y-1.5">
					{form.urls.map((u, i) => (
						<li key={`${u}-${i}`}>
							<a
								href={u}
								target="_blank"
								rel="noopener"
								class="link text-sm break-words"
							>
								{u}
							</a>
						</li>
					))}
				</ul>
			</PaneSection>
		)}
		{form.socialProfiles.length > 0 && (
			<PaneSection title="Social">
				<ServiceList values={form.socialProfiles} />
			</PaneSection>
		)}
		{form.impps.length > 0 && (
			<PaneSection title="Instant messaging">
				<ServiceList values={form.impps} />
			</PaneSection>
		)}
	</>
);

// Everything else worth showing about the contact, in the pane's reading order
const ContactDetails = ({
	form,
	relations,
	dates,
	identity,
	categories,
}: {
	form: ContactFormData;
	relations: ReadonlyArray<ResolvedRelation>;
	dates: ReadonlyArray<DetailEntry>;
	identity: ReadonlyArray<DetailEntry>;
	categories: ReadonlyArray<string>;
}): VNode => (
	<>
		{relations.length > 0 && (
			<PaneSection title="Related people">
				<RelationList relations={relations} />
			</PaneSection>
		)}
		{dates.length > 0 && (
			<PaneSection title="Dates">
				{dates.map((d) => (
					<DetailRow key={d.label} label={d.label}>
						{d.value}
					</DetailRow>
				))}
			</PaneSection>
		)}
		{identity.length > 0 && (
			<PaneSection title="Details">
				{identity.map((d) => (
					<DetailRow key={d.label} label={d.label}>
						{d.value}
					</DetailRow>
				))}
			</PaneSection>
		)}
		{categories.length > 0 && (
			<PaneSection title="Categories">
				<div class="flex flex-wrap gap-1.5">
					{categories.map((c) => (
						<Badge key={c}>{c}</Badge>
					))}
				</div>
			</PaneSection>
		)}
		{form.note !== "" && (
			<PaneSection title="Note">
				<p class="text-fg text-sm break-words whitespace-pre-wrap">
					{form.note}
				</p>
			</PaneSection>
		)}
		{form.otherProps.length > 0 && (
			<PaneSection title="Other">
				<ul class="space-y-1.5">
					{form.otherProps.map((p, i) => (
						<li
							key={`${p.name}-${i}`}
							class="flex items-baseline gap-2 text-sm"
						>
							<span class="text-muted shrink-0 font-mono text-xs">
								{p.name}
							</span>
							<span class="text-fg min-w-0 break-words">{p.value}</span>
						</li>
					))}
				</ul>
			</PaneSection>
		)}
	</>
);

export const ContactPreviewPane = ({
	form,
	instanceId,
	relations = [],
	standalone = false,
}: {
	form: ContactFormData;
	instanceId: string;
	/** Relations with their UID targets already resolved to links. */
	relations?: ReadonlyArray<ResolvedRelation>;
	/** True for the no-JS full-page render (Back links to the list instead of
	 * closing an overlay). */
	standalone?: boolean;
}): VNode => {
	const editHref = `/ui/contacts/${instanceId}`;
	const photoSrc = photoSrcFor(form.photo, instanceId);
	const orgLine = [form.title, form.org]
		.filter((s) => s.trim() !== "")
		.join(", ");
	const structured = fullName(form);
	const dates = [
		form.bday !== "" ? { label: "Birthday", value: form.bday } : undefined,
		form.anniversary !== ""
			? { label: "Anniversary", value: form.anniversary }
			: undefined,
	].filter((d): d is DetailEntry => d !== undefined);
	const identity = [
		form.nickname !== ""
			? { label: "Nickname", value: form.nickname }
			: undefined,
		structured !== "" && structured !== form.fn.trim()
			? { label: "Name", value: structured }
			: undefined,
		form.pronouns !== ""
			? { label: "Pronouns", value: form.pronouns }
			: undefined,
		form.gender !== "" ? { label: "Gender", value: form.gender } : undefined,
		form.kind !== "" ? { label: "Kind", value: form.kind } : undefined,
	].filter((d): d is DetailEntry => d !== undefined);
	const categories = form.categoriesCsv
		.split(",")
		.map((s) => s.trim())
		.filter((s) => s !== "");

	return (
		<PaneFrame standalone={standalone} backHref="/ui/contacts">
			<div class="flex items-start gap-3">
				{photoSrc !== "" ? (
					<img
						src={photoSrc}
						alt=""
						loading="lazy"
						class="bg-surface-2 size-16 shrink-0 rounded-full object-cover"
					/>
				) : (
					<span
						class="bg-surface-2 text-muted flex size-16 shrink-0 items-center justify-center rounded-full text-xl font-medium"
						aria-hidden="true"
					>
						{(form.fn.trim().charAt(0) || "?").toUpperCase()}
					</span>
				)}
				<div class="min-w-0 flex-1">
					<h2 class="text-fg text-lg font-semibold break-words">
						{form.fn || "(no name)"}
					</h2>
					{orgLine !== "" && (
						<p class="text-muted text-sm break-words">{orgLine}</p>
					)}
				</div>
				<LinkButton
					href={editHref}
					size="sm"
					data-edit-contact
					data-pane-focus
					class="shrink-0"
				>
					<IconEdit class="size-4" />
					Edit
				</LinkButton>
			</div>

			<ContactMethods form={form} />
			<ContactDetails
				form={form}
				relations={relations}
				dates={dates}
				identity={identity}
				categories={categories}
			/>
		</PaneFrame>
	);
};

// The pane shell rendered once on the list page; client/detail-pane.ts opens it on a row click
export const ContactsPaneContainer = (): VNode => (
	<DetailPaneContainer label="Contact preview" closeOn={["contacts:changed"]}>
		<PanePlaceholder />
	</DetailPaneContainer>
);

// Empty state shown in the desktop pane before a contact is selected.
const PanePlaceholder = (): VNode => (
	<div class="text-muted flex h-full items-center justify-center p-6 text-center text-sm">
		Select a contact to preview.
	</div>
);
