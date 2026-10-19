-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

CREATE TABLE "push_outbox" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"resource_type" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"sync_token" bigint,
	"suppress_registration_ids" uuid[],
	CONSTRAINT "push_outbox_resource_type_check" CHECK ((resource_type = ANY (ARRAY['collection'::text, 'principal'::text, 'home-cal'::text, 'home-card'::text, 'home-inbox'::text, 'home-outbox'::text, 'home-col'::text]))),
	CONSTRAINT "push_outbox_kind_check" CHECK ((kind = ANY (ARRAY['content'::text, 'property'::text])))
);
--> statement-breakpoint
CREATE TABLE "push_server_key" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"singleton" boolean DEFAULT true NOT NULL,
	"vapid_public_key" text NOT NULL,
	"vapid_private_key" text NOT NULL,
	"topic_key" text NOT NULL,
	CONSTRAINT "push_server_key_singleton_check" CHECK (singleton)
);
--> statement-breakpoint
CREATE TABLE "push_subscription" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"resource_type" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"owner_principal_id" uuid NOT NULL,
	"push_resource" text NOT NULL,
	"content_encoding" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth_secret" text NOT NULL,
	"content_depth" integer,
	"property_depth" integer,
	"property_props" jsonb,
	"expires_at" timestamptz NOT NULL,
	"last_success_at" timestamptz,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "push_subscription_resource_type_check" CHECK ((resource_type = ANY (ARRAY['collection'::text, 'principal'::text, 'home-cal'::text, 'home-card'::text, 'home-inbox'::text, 'home-outbox'::text, 'home-col'::text]))),
	CONSTRAINT "push_subscription_content_encoding_check" CHECK (content_encoding = 'aes128gcm'),
	CONSTRAINT "push_subscription_trigger_check" CHECK (content_depth IS NOT NULL OR property_depth IS NOT NULL),
	CONSTRAINT "push_subscription_depth_check" CHECK ((content_depth IS NULL OR content_depth IN (-1, 0, 1))
			    AND (property_depth IS NULL OR property_depth IN (-1, 0, 1))),
	CONSTRAINT "push_subscription_push_resource_check" CHECK (push_resource LIKE 'https://%' AND length(push_resource) <= 2048)
);
--> statement-breakpoint
CREATE INDEX "idx_push_outbox_claim" ON "push_outbox" ("resource_type","resource_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "unique_push_server_key_singleton" ON "push_server_key" ("singleton");--> statement-breakpoint
CREATE UNIQUE INDEX "unique_push_subscription_resource" ON "push_subscription" ("resource_type","resource_id","push_resource");--> statement-breakpoint
CREATE INDEX "idx_push_subscription_expires" ON "push_subscription" ("expires_at");--> statement-breakpoint
CREATE INDEX "idx_push_subscription_owner" ON "push_subscription" ("owner_principal_id");--> statement-breakpoint
ALTER TABLE "push_subscription" ADD CONSTRAINT "push_subscription_owner_principal_id_principal_id_fkey" FOREIGN KEY ("owner_principal_id") REFERENCES "principal"("id") ON DELETE CASCADE;