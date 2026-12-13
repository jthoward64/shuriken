// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import process from "node:process";

/** The arguments after the executable and script */
export const commandLineArgs = (): ReadonlyArray<string> =>
	process.argv.slice(2);
