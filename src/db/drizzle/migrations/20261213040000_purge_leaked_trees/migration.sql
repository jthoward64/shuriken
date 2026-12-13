-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

-- Component trees replaced by an edit; their properties, parameters and index rows cascade
DELETE FROM dav_component WHERE deleted_at IS NOT NULL;--> statement-breakpoint

-- Entities whose instances were purged, with their trees and index rows by cascade
DELETE FROM dav_entity e
WHERE NOT EXISTS (SELECT 1 FROM dav_instance i WHERE i.entity_id = e.id);
