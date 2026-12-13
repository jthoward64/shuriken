// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import { HTTP_NOT_FOUND } from "#src/http/status.ts";
import { ClientJsService } from "#src/http/ui/client/index.ts";
import { encodedAssetResponse } from "#src/http/ui/encoded-asset.ts";

// ---------------------------------------------------------------------------
// GET /static/<name> — serves a browser script (or a CSS file extracted from
// one, e.g. calendar.css from calendar.client.ts's `import
// "fullcalendar/skeleton.css"`) bundled at build time. Same cache story as the
// design-system stylesheet: strong ETag + conditional-GET, with precompressed
// variants negotiated per request against Accept-Encoding.
// ---------------------------------------------------------------------------

export const clientJsHandler = (
	req: Request,
	name: string,
): Effect.Effect<Response, never, ClientJsService> =>
	Effect.map(ClientJsService, ({ assets }) =>
		Option.match(Option.fromNullishOr(assets.get(name)), {
			onNone: () => new Response(null, { status: HTTP_NOT_FOUND }),
			onSome: (asset) =>
				encodedAssetResponse(
					req,
					asset,
					name.endsWith(".css")
						? "text/css; charset=utf-8"
						: "text/javascript; charset=utf-8",
				),
		}),
	);
