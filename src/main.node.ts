// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { NodeRuntime } from "@effect/platform-node";
import { Layer } from "effect";
import { HttpListenerNode } from "#src/platform/http-listener.node.ts";
import { ServerLayer } from "#src/server.ts";

NodeRuntime.runMain(
	Layer.launch(ServerLayer.pipe(Layer.provide(HttpListenerNode))),
);
