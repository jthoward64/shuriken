// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineConfig } from "vitest/config";

const TEST_TIMEOUT_MS = 60_000;
const HOOK_TIMEOUT_MS = 120_000;
// Each integration file boots its own PGlite instances, about 128 MiB apiece
const INTEGRATION_WORKERS = 4;
// Bun loads .env into every worker it starts; unit tests must run without it, as they do on Node
const UNIT_EXEC_ARGV = "Bun" in globalThis ? ["--no-env-file"] : [];

export default defineConfig({
	test: {
		testTimeout: TEST_TIMEOUT_MS,
		hookTimeout: HOOK_TIMEOUT_MS,
		projects: [
			{
				extends: true,
				test: {
					name: "unit",
					include: ["src/**/*.unit.test.{ts,tsx}"],
					execArgv: UNIT_EXEC_ARGV,
					sequence: { groupOrder: 0 },
				},
			},
			{
				extends: true,
				test: {
					name: "integration",
					include: ["src/**/*.integration.test.{ts,tsx}"],
					maxWorkers: INTEGRATION_WORKERS,
					sequence: { groupOrder: 1 },
				},
			},
		],
	},
});
