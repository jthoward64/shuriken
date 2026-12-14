-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

ALTER TABLE "cal_index" DROP COLUMN "metadata_ascii_fold";--> statement-breakpoint
ALTER TABLE "cal_index" DROP COLUMN "metadata_unicode_fold";--> statement-breakpoint
ALTER TABLE "dav_property" DROP COLUMN "value_text_ascii_fold";--> statement-breakpoint
ALTER TABLE "dav_property" DROP COLUMN "value_text_unicode_fold";