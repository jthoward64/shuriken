// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Option } from "effect";

const STATUS_LABELS: Readonly<Record<string, string>> = {
	"": "Needs action",
	"NEEDS-ACTION": "Needs action",
	"IN-PROCESS": "In progress",
	COMPLETED: "Completed",
	CANCELLED: "Cancelled",
};

/** Human label for a VTODO STATUS; an unset status reads as needing action */
export const taskStatusLabel = (status: string): string =>
	STATUS_LABELS[status] ?? status;

const HIGH_MAX = 4;
const MEDIUM = 5;

/** "High (1)", "Medium (5)" or "Low (9)" per RFC 5545 section 3.8.1.9; absent when unset */
export const priorityLabel = (
	priority: number | null,
): Option.Option<string> => {
	if (priority === null) {
		return Option.none();
	}
	if (priority === 0) {
		return Option.some("None");
	}
	if (priority <= HIGH_MAX) {
		return Option.some(`High (${priority})`);
	}
	return Option.some(
		priority === MEDIUM ? `Medium (${priority})` : `Low (${priority})`,
	);
};
