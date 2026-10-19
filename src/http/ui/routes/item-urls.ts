// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// UI URLs for single events and tasks, shared by the server views and the client bundles, so it imports nothing

export type PreviewVariant = "pane" | "hover";

/** Preview URL, selecting one occurrence by recurrence key and asking for the hover card when needed */
const previewUrl = (
	base: string,
	recurrence: string | null,
	variant: PreviewVariant,
): string => {
	const params = new URLSearchParams();
	if (recurrence !== null) {
		params.set("recurrence", recurrence);
	}
	if (variant === "hover") {
		params.set("variant", "hover");
	}
	const query = params.toString();
	return query === "" ? `${base}/preview` : `${base}/preview?${query}`;
};

export const eventUrls = (instanceId: string) => ({
	edit: `/ui/calendar/events/${instanceId}`,
	preview: (
		recurrence: string | null = null,
		variant: PreviewVariant = "pane",
	) => previewUrl(`/ui/calendar/events/${instanceId}`, recurrence, variant),
	update: `/ui/api/calendar/events/${instanceId}/update`,
	delete: `/ui/api/calendar/events/${instanceId}/delete`,
});

export const taskUrls = (instanceId: string) => ({
	edit: `/ui/tasks/${instanceId}`,
	preview: (
		recurrence: string | null = null,
		variant: PreviewVariant = "pane",
	) => previewUrl(`/ui/tasks/${instanceId}`, recurrence, variant),
	update: `/ui/api/tasks/${instanceId}/update`,
	delete: `/ui/api/tasks/${instanceId}/delete`,
	toggle: `/ui/api/tasks/${instanceId}/toggle`,
});

export const eventCreateUrl = (collectionId: string): string =>
	`/ui/api/calendar/${collectionId}/events/create`;

export const taskCreateUrl = (collectionId: string): string =>
	`/ui/api/tasks/${collectionId}/tasks/create`;
