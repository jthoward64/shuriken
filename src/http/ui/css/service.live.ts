// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer } from "effect";
import { AppConfigService } from "#src/config.ts";
import { uiAssetPath } from "../asset-root.ts";
import { loadEncodedAsset } from "../encoded-asset.ts";
import { CssService } from "./service.ts";

// ---------------------------------------------------------------------------
// CssServiceLive — loads the stylesheet compiled by `bun run ui:css`.
//
// Compilation happens ahead of time rather than at startup: the
// Tailwind/PostCSS/cssnano toolchain costs ~36 MB of heap (~74 MB RSS) and is
// only needed once, so importing it here would keep a compiler resident in the
// server process for its whole lifetime. scripts/build-css.ts runs it in a
// separate short-lived process instead. Ahead-of-time also suits the runtime's
// read-only root filesystem, which could not write compiler output anyway.
// ---------------------------------------------------------------------------

export const CssServiceLive = Layer.effect(
	CssService,
	Effect.gen(function* () {
		const config = yield* AppConfigService;
		const appCss = uiAssetPath(config, "app.css");
		const asset = yield* loadEncodedAsset(
			appCss,
			`missing compiled stylesheet at ${appCss} - run \`bun run ui:assets\``,
		);
		yield* Effect.logInfo("loaded UI stylesheet", {
			bytes: asset.identity.body.length,
			etag: asset.identity.etag,
			codings: Array.from(asset.encoded.keys()),
		});
		return { asset };
	}),
);
