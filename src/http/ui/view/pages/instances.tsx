// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { VNode } from "preact";
import type { SharePanelData } from "#src/http/ui/helpers/share-panel.ts";
import { Card } from "../components/display.tsx";
import { Breadcrumb, PageHeader } from "../components/page-header.tsx";

import { SharePanel } from "./share-panel.tsx";

// ---------------------------------------------------------------------------
// Per-instance ACL editor — share or unshare a single event without granting
// access to the whole calendar. Mirrors the panel on collection-edit.
// ---------------------------------------------------------------------------

export interface InstanceAclPageProps {
	readonly title: string;
	readonly slug: string;
	readonly collectionId: string;
	readonly sharePanel: SharePanelData | undefined;
}

export const InstanceAclPage = ({
	title,
	slug,
	collectionId,
	sharePanel,
}: InstanceAclPageProps): VNode => (
	<div class="mx-auto max-w-2xl space-y-6">
		<div>
			<Breadcrumb
				items={[{ label: "Calendar", href: "/ui/calendar" }, { label: title }]}
			/>
			<PageHeader title={title} />
		</div>

		<Card>
			<div class="space-y-2">
				<p class="text-muted text-sm">
					Resource slug: <span class="font-mono text-fg">{slug}</span>
				</p>
				<p class="text-muted text-sm">
					Parent calendar:{" "}
					<a href={`/ui/collections/${collectionId}`} class="link">
						{collectionId}
					</a>
				</p>
			</div>
		</Card>

		<SharePanel data={sharePanel} />
	</div>
);
