// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Context } from "effect";
import type { EncodedAsset } from "../encoded-asset.ts";

// ---------------------------------------------------------------------------
// CssService — the compiled, minified design-system stylesheet.
//
// Tailwind is compiled once at layer construction (server startup) and held in
// memory. The values are served verbatim by the CSS asset handler; nothing
// recompiles per request.
// ---------------------------------------------------------------------------

export interface CssServiceShape {
	/** The compiled + minified CSS bundle and its precompressed variants. */
	readonly asset: EncodedAsset;
}

export class CssService extends Context.Service<CssService, CssServiceShape>()(
	"CssService",
) {}
