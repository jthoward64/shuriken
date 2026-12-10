-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

-- @effect/sql-pg's listen drops a notification whose payload is empty, so both wake-ups carry a constant one; identical (channel, payload) pairs still collapse within a transaction
CREATE OR REPLACE FUNCTION push_enqueue(
    p_resource_type text,
    p_resource_id uuid,
    p_kind text,
    p_sync_token bigint
)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
    v_raw text;
    v_suppress uuid[];
BEGIN
    -- Section 4.2: the HTTP edge puts the registration ids named by the
    -- request's Push-Dont-Notify header into this transaction-local GUC before
    -- it performs the write.
    v_raw := nullif(current_setting('shuriken.push_dont_notify', true), '');

    -- The asterisk form asks for no notification at all in the context of the
    -- operation, so the change never reaches the outbox.
    IF v_raw = '*' THEN
        RETURN;
    END IF;

    IF v_raw IS NOT NULL THEN
        BEGIN
            v_suppress := string_to_array(v_raw, ',')::uuid[];
        EXCEPTION WHEN OTHERS THEN
            -- "A server MUST ignore invalid values"
            v_suppress := NULL;
        END;
    END IF;

    INSERT INTO push_outbox (
        resource_type, resource_id, kind, sync_token, suppress_registration_ids
    )
    VALUES (p_resource_type, p_resource_id, p_kind, p_sync_token, v_suppress);

    PERFORM pg_notify('shuriken_push', 'wake');
END;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION notify_imip_outbox()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM pg_notify('shuriken_imip', 'wake');
    RETURN NULL;
END;
$$;
