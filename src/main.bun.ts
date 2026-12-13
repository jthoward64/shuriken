// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { BunRuntime } from "@effect/platform-bun";
import { program } from "#src/cli.ts";
import { HttpListenerBun } from "#src/platform/http-listener.bun.ts";
import { commandLineArgs } from "#src/platform/process.ts";

BunRuntime.runMain(program(commandLineArgs(), HttpListenerBun));
