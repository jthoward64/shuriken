-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

CREATE TABLE "schedule_reply_state" (
	"entity_id" uuid,
	"attendee" text,
	"recurrence_key" text,
	"sequence" integer NOT NULL,
	"dtstamp" timestamptz,
	CONSTRAINT "schedule_reply_state_pkey" PRIMARY KEY("entity_id","attendee","recurrence_key")
);
--> statement-breakpoint
ALTER TABLE "schedule_reply_state" ADD CONSTRAINT "schedule_reply_state_entity_id_dav_entity_id_fkey" FOREIGN KEY ("entity_id") REFERENCES "dav_entity"("id") ON DELETE CASCADE;