// SPDX-License-Identifier: GPL-3.0-or-later
// biome-ignore-all lint/plugin: plain browser script with no Effect

// The read-only detail pane: a `popover="auto"` overlay whose body is fetched from a preview URL. Ids match view/components/detail-pane.tsx
export const DETAIL_PANE_ID = "detail-pane";
const DETAIL_PANE_BODY_ID = "detail-pane-body";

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

// `:popover-open` is a syntax error without popover support, so it is feature-checked once
const popoverOpenSupported =
	typeof CSS !== "undefined" &&
	typeof CSS.supports === "function" &&
	CSS.supports("selector(:popover-open)");

const paneEl = (): HTMLElement | null =>
	document.querySelector<HTMLElement>(`#${DETAIL_PANE_ID}`);

let token = 0;

/** Loads `url` into the pane and shows it; without htmx or popover support, opens the standalone page in a new tab */
export const openDetailPane = (url: string): void => {
	const htmx = getHtmx();
	const pane = paneEl();
	if (!(htmx && pane) || typeof pane.showPopover !== "function") {
		window.open(url, "_blank");
		return;
	}
	const mine = ++token;
	if (!(popoverOpenSupported && pane.matches(":popover-open"))) {
		pane.showPopover();
	}
	// A superseded fetch must not steal focus from a newer selection
	htmx
		.ajax("GET", url, { target: `#${DETAIL_PANE_BODY_ID}`, swap: "innerHTML" })
		.then(() => {
			if (mine === token) {
				pane.querySelector<HTMLElement>("[data-pane-focus]")?.focus();
			}
		})
		// A failed fetch leaves the pane showing what it had
		.catch((error: unknown) => {
			console.error("detail pane fetch failed", error);
		});
};

export const closeDetailPane = (): void => {
	const pane = paneEl();
	if (pane && typeof pane.togglePopover === "function") {
		pane.togglePopover(false);
	}
};

const onClick = (e: MouseEvent): void => {
	const t = e.target;
	if (!(t instanceof Element) || e.defaultPrevented || e.button !== 0) {
		return;
	}
	// Modified clicks keep the link's own new-tab behavior
	if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
		return;
	}
	const trigger = t.closest("a[data-open-pane]");
	if (trigger instanceof HTMLAnchorElement) {
		e.preventDefault();
		openDetailPane(trigger.href);
	}
};

// Closes the pane on each event named in the pane's `data-close-on`, the HX-Trigger a successful write emits
const bindCloseEvents = (): void => {
	const names = paneEl()?.dataset.closeOn?.split(" ") ?? [];
	for (const name of names.filter((n) => n !== "")) {
		document.body.addEventListener(name, closeDetailPane);
	}
};

/** Wires `[data-open-pane]` links and the pane's close events; a document flag keeps two bundles from both installing */
export const installDetailPane = (): void => {
	const root = document.documentElement;
	if (root.dataset.detailPane === "on") {
		return;
	}
	root.dataset.detailPane = "on";
	document.addEventListener("click", onClick);
	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", bindCloseEvents);
	} else {
		bindCloseEvents();
	}
};
