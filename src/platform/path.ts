// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	isAbsolute as nodeIsAbsolute,
	join as nodeJoin,
	relative as nodeRelative,
	resolve as nodeResolve,
} from "node:path";
import { fileURLToPath } from "node:url";

// Filesystem path arithmetic; pure string functions, so free functions rather than a service
export const isAbsolute = nodeIsAbsolute;
export const join = nodeJoin;
export const relative = nodeRelative;
export const resolve = nodeResolve;
export const fromFileUrl = (url: URL): string => fileURLToPath(url);
