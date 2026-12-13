// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Development loop: runs the server, rebuilds the stylesheet when the styles
// change and the browser scripts when the client sources change (recompressing
// both, so no stale precompressed copy is served), and restarts the server
// after any source change. Run with `bun run dev`, after `bun run ui:assets`.

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { watch } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "src");
const STYLES = path.join("http", "ui", "styles");
const CLIENT = path.join("http", "ui", "client");
const STATIC = path.join("http", "ui", "static");
const DEBOUNCE_MS = 200;

let server: ChildProcess | undefined;
let pending = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;

const startServer = (): void => {
	server = spawn(process.execPath, ["src/main.bun.ts"], {
		cwd: ROOT,
		stdio: "inherit",
	});
};

const run = (script: string): void => {
	spawnSync(process.execPath, [script], { cwd: ROOT, stdio: "inherit" });
};

const rebuild = (): void => {
	const changed = [...pending];
	pending = new Set();
	const styles = changed.some((file) => file.startsWith(STYLES));
	const client = changed.some((file) => file.startsWith(CLIENT));
	if (styles) {
		run("scripts/build-css.ts");
	}
	if (client) {
		run("scripts/build-client-js.ts");
	}
	if (styles || client) {
		run("scripts/compress-assets.ts");
	}
	server?.once("exit", startServer);
	server?.kill();
};

watch(SRC, { recursive: true }, (_event, file) => {
	// The builds write into static/; those writes are not changes to react to
	if (file === null || file.startsWith(STATIC)) {
		return;
	}
	pending.add(file);
	clearTimeout(timer);
	timer = setTimeout(rebuild, DEBOUNCE_MS);
});

startServer();
