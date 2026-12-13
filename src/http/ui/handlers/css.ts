// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect } from "effect";
import { CssService } from "#src/http/ui/css/index.ts";
import { encodedAssetResponse } from "#src/http/ui/encoded-asset.ts";

// ---------------------------------------------------------------------------
// GET /static/app.css - serves the design-system stylesheet compiled at build
// time. Cache-friendly: strong ETag + conditional-GET so browsers revalidate
// with a cheap 304 rather than re-downloading. Precompressed variants are
// negotiated per request against Accept-Encoding.
// ---------------------------------------------------------------------------

export const cssAssetHandler = (
	req: Request,
): Effect.Effect<Response, never, CssService> =>
	Effect.map(CssService, ({ asset }) =>
		encodedAssetResponse(req, asset, "text/css; charset=utf-8"),
	);
