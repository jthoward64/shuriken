// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { BunRuntime } from "@effect/platform-bun";
import { Layer } from "effect";
import { HttpListenerBun } from "#src/platform/http-listener.bun.ts";
import { ServerLayer } from "#src/server.ts";

BunRuntime.runMain(
	Layer.launch(ServerLayer.pipe(Layer.provide(HttpListenerBun))),
);
