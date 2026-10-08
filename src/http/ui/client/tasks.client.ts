// SPDX-License-Identifier: GPL-3.0-or-later
// biome-ignore-all lint/plugin: plain browser script with no Effect
import { installDetailPane } from "./detail-pane.ts";

// Tasks page enhancement: the detail pane, the edit dialog opened from the pane or a row, and closing the dialogs once a write succeeds. Ids match view/pages/tasks/task-popovers.tsx

const NEW_POPOVER_ID = "new-task-popover";
const EDIT_POPOVER_ID = "edit-task-popover";
const EDIT_BODY_ID = "edit-task-popover-body";

type HtmxAjax = (
	verb: string,
	path: string,
	options: { target: string; swap: string },
) => Promise<void>;

const getHtmx = (): { ajax: HtmxAjax } | undefined => {
	const h = (globalThis as Record<string, unknown>).htmx;
	return typeof h === "object" && h !== null && "ajax" in h
		? (h as { ajax: HtmxAjax })
		: undefined;
};

const dialogById = (id: string): HTMLDialogElement | null => {
	const el = document.querySelector(`#${CSS.escape(id)}`);
	return el instanceof HTMLDialogElement ? el : null;
};

// Loads the edit form into its dialog, or navigates to the edit page without htmx
const openEditDialog = (url: string): void => {
	const htmx = getHtmx();
	const dialog = dialogById(EDIT_POPOVER_ID);
	if (!(htmx && dialog)) {
		window.location.href = url;
		return;
	}
	if (!dialog.open) {
		dialog.showModal();
	}
	htmx
		.ajax("GET", url, { target: `#${EDIT_BODY_ID}`, swap: "innerHTML" })
		// A failed fetch leaves the dialog showing its loading state
		.catch((error: unknown) => {
			console.error("edit dialog fetch failed", error);
		});
};

installDetailPane();

document.addEventListener("click", (e) => {
	const t = e.target;
	if (!(t instanceof Element)) {
		return;
	}
	const edit = t.closest("a[data-edit-task]");
	if (edit instanceof HTMLAnchorElement) {
		e.preventDefault();
		openEditDialog(edit.href);
	}
});

// A successful write closes the dialogs; the list refreshes itself and the pane closes on the same trigger
document.body.addEventListener("shuriken:tasks-refresh", () => {
	for (const id of [NEW_POPOVER_ID, EDIT_POPOVER_ID]) {
		const dialog = dialogById(id);
		if (dialog?.open) {
			dialog.close();
		}
	}
	dialogById(NEW_POPOVER_ID)?.querySelector("form")?.reset();
});
