<!--
SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
SPDX-License-Identifier: AGPL-3.0-or-later
-->

- Comments cleanup
- Calendar UI overhaul (plan: documentation/planning/calendar-rework.md)
- Tasks UI overhaul (same plan)
- Automatic screenshot generation
- UI tests
- E2E tests
- Switch to node from deno
- Support https://www.rfc-editor.org/info/rfc10051/
- Move to @catenarycloud/linteffect 0.1.0 (pinned at 0.0.9): it drops no-effect-fn-generator, fixes the severity bug that keeps no-effect-succeed-variable/no-flatmap-ladder/warn-effect-sync-wrapper out of biome.jsonc, no longer flags list spreads in no-fragmented-const-assembly (also left out until then), and reports ~340 new hits, mostly no-try-catch and no-effect-wrapper-alias on test runtime helpers
