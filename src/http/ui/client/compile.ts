// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Client-side TypeScript bundling — the JS counterpart to css/compile.ts.
//
// Browser entry points under this directory are bundled with esbuild into a
// single self-contained script, at build time (scripts/build-client-js.ts),
// and served from /static/*.js. Kept framework-agnostic (a plain async
// function). npm imports, including subpath exports, resolve from
// node_modules.
// ---------------------------------------------------------------------------

import { build } from "esbuild";

export interface BundleClientOptions {
	/** File path of the browser entry module. */
	readonly entry: string;
	/** When false, skip minification (readable debug output). */
	readonly minify?: boolean;
}

export interface BundleClientResult {
	readonly js: string;
	/**
	 * Extracted CSS, present only when the entry imports a `.css` file as a
	 * side effect (e.g. `import "fullcalendar/skeleton.css"`). esbuild only
	 * splits CSS into a separate output when `outdir` is set; nothing is
	 * written there since `write: false` keeps everything in memory.
	 */
	readonly css: string | undefined;
}

export const bundleClient = async ({
	entry,
	minify = true,
}: BundleClientOptions): Promise<BundleClientResult> => {
	const result = await build({
		entryPoints: [entry],
		bundle: true,
		outdir: "dist",
		write: false,
		platform: "browser",
		// classic <script> tags share one global scope; keep each bundle's top-level names private
		format: "iife",
		minify,
		logLevel: "silent",
	});
	const js = result.outputFiles.find((f) => f.path.endsWith(".js"));
	const css = result.outputFiles.find((f) => f.path.endsWith(".css"));
	if (!js) {
		throw new Error("esbuild produced no JS output");
	}
	return { js: js.text, css: css?.text };
};
