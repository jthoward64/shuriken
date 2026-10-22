-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

-- A row without a rendered message can never be sent
DELETE FROM "dav_schedule_message";--> statement-breakpoint
ALTER TABLE "dav_schedule_message" ADD COLUMN "payload" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "dav_schedule_message" ADD COLUMN "sender_user_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "dav_schedule_message" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "dav_schedule_message" ADD COLUMN "next_attempt_at" timestamptz DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "dav_schedule_message" ALTER COLUMN "entity_id" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_dav_schedule_message_due" ON "dav_schedule_message" ("next_attempt_at") WHERE ((status = 'pending') AND (deleted_at IS NULL));--> statement-breakpoint
CREATE INDEX "idx_dav_schedule_message_entity_recipient" ON "dav_schedule_message" ("entity_id","recipient") WHERE ((status = 'pending') AND (deleted_at IS NULL));--> statement-breakpoint
ALTER TABLE "dav_schedule_message" ADD CONSTRAINT "dav_schedule_message_sender_user_id_user_id_fkey" FOREIGN KEY ("sender_user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "dav_schedule_message" DROP CONSTRAINT "dav_schedule_message_entity_id_dav_entity_id_fkey", ADD CONSTRAINT "dav_schedule_message_entity_id_dav_entity_id_fkey" FOREIGN KEY ("entity_id") REFERENCES "dav_entity"("id") ON DELETE SET NULL;