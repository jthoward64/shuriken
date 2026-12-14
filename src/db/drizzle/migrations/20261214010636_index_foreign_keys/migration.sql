-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

CREATE INDEX "idx_dav_acl_principal" ON "dav_acl" ("principal_id");--> statement-breakpoint
CREATE INDEX "idx_bulk_job_collection" ON "bulk_job" ("collection_id");--> statement-breakpoint
CREATE INDEX "idx_dav_collection_parent" ON "dav_collection" ("parent_collection_id");--> statement-breakpoint
CREATE INDEX "idx_dav_collection_schedule_default_calendar" ON "dav_collection" ("schedule_default_calendar_id");--> statement-breakpoint
CREATE INDEX "idx_dav_schedule_message_entity" ON "dav_schedule_message" ("entity_id");--> statement-breakpoint
CREATE INDEX "idx_dav_schedule_message_sender_user" ON "dav_schedule_message" ("sender_user_id");--> statement-breakpoint
CREATE INDEX "idx_share_link_user" ON "share_link" ("user_id");--> statement-breakpoint
CREATE INDEX "idx_share_link_calendars_calendar" ON "share_link_calendars" ("calendar_id");