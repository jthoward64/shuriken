-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

-- Wakes the iMIP outbox worker (scheduling/outbox-worker.live.ts) once per statement that queues messages
CREATE OR REPLACE FUNCTION notify_imip_outbox()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM pg_notify('shuriken_imip', '');
    RETURN NULL;
END;
$$;
--> statement-breakpoint

CREATE TRIGGER imip_outbox_after_insert
AFTER INSERT ON dav_schedule_message
FOR EACH STATEMENT EXECUTE FUNCTION notify_imip_outbox();
