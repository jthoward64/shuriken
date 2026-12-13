// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { NodeRuntime } from "@effect/platform-node";
import { program } from "#src/cli.ts";
import { HttpListenerNode } from "#src/platform/http-listener.node.ts";
import { commandLineArgs } from "#src/platform/process.ts";

NodeRuntime.runMain(program(commandLineArgs(), HttpListenerNode));
