// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import tailwindcss from "@tailwindcss/postcss";
import postcss from "postcss";

export interface CompileOptions {
	/** Raw contents of input.css */
	readonly input: string;
	/** Path of input.css, which its `@import` and `@source` paths resolve against */
	readonly from: string;
	/** When false, skip minification (faster; used for readable debug output) */
	readonly minify?: boolean;
}

/** Compiles the design-system stylesheet with Tailwind; theme and sources are declared in the CSS itself */
export const compileCss = async ({
	input,
	from,
	minify = true,
}: CompileOptions): Promise<string> => {
	const result = await postcss([
		tailwindcss({ optimize: minify ? { minify: true } : false }),
	]).process(input, { from });
	return result.css;
};
