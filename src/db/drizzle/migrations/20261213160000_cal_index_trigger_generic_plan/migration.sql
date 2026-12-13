-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

-- A CREATE OR REPLACE of this function must repeat this SET clause or it is dropped
ALTER FUNCTION maintain_cal_index_on_instance_change() SET plan_cache_mode = force_generic_plan;
