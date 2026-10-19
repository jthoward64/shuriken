-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

DROP INDEX "unique_collection_slug_per_owner";--> statement-breakpoint
CREATE UNIQUE INDEX "unique_collection_slug_per_owner_type" ON "dav_collection" ("owner_principal_id","collection_type","slug") WHERE (deleted_at IS NULL);