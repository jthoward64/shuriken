-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

DROP INDEX "idx_cal_index_component_active";--> statement-breakpoint
CREATE INDEX "idx_cal_index_component" ON "cal_index" ("component_id");