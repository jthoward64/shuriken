-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

-- ---------------------------------------------------------------------------
-- WebDAV-Push change detection (draft-bitfire-webdav-push-00 sections 3.1.1,
-- 3.1.2, 4.2)
--
-- Change detection lives in Postgres rather than in application code because
-- dav_instance is written from roughly twenty call sites - the DAV edge, the
-- /ui API, ICS/VCF import, inbound iMIP over LMTP, external-calendar sync, the
-- birthday generator, bulk jobs, trash restore - and five of those never touch
-- the HTTP stack at all. A trigger cannot be forgotten by a new write path.
--
-- Every enqueue also fires pg_notify on 'shuriken_push'. Postgres collapses
-- identical (channel, payload) notifications within one transaction, so the
-- payload is deliberately empty and a 500-row import wakes the listener once.
-- ---------------------------------------------------------------------------

-- Maps a collection type to the push resource type of the home it is listed
-- in, mirroring COLLECTION_TYPE_TO_NAMESPACE in
-- src/domain/types/collection-namespace.ts
CREATE OR REPLACE FUNCTION push_home_resource_type(p_collection_type text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE p_collection_type
        WHEN 'calendar'    THEN 'home-cal'
        WHEN 'addressbook' THEN 'home-card'
        WHEN 'inbox'       THEN 'home-inbox'
        WHEN 'outbox'      THEN 'home-outbox'
        ELSE 'home-col'
    END;
$$;
--> statement-breakpoint

-- Single entry point for every trigger below: applies Push-Dont-Notify, writes
-- the outbox row, and wakes the listener.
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

    PERFORM pg_notify('shuriken_push', '');
END;
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Content updates on a collection (section 3.1.1)
--
-- Runs AFTER, so sync_token_before_instance_change has already assigned
-- NEW.sync_revision and the push message can carry the post-change
-- {DAV:}sync-token.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION push_on_instance_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        -- A hard delete that is the FK cascade of the collection's own removal
        -- would enqueue a content update for a collection that no longer
        -- exists; the home-set notification covers that case instead.
        IF NOT EXISTS (SELECT 1 FROM dav_collection WHERE id = OLD.collection_id) THEN
            RETURN NULL;
        END IF;
        PERFORM push_enqueue('collection', OLD.collection_id, 'content', NULL);
        RETURN NULL;
    END IF;

    PERFORM push_enqueue('collection', NEW.collection_id, 'content', NEW.sync_revision);
    RETURN NULL;
END;
$$;
--> statement-breakpoint

CREATE TRIGGER push_after_instance_change
AFTER INSERT OR UPDATE OR DELETE ON dav_instance
FOR EACH ROW EXECUTE FUNCTION push_on_instance_change();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Content updates on a collection home
--
-- A collection appearing in or disappearing from a home is a content update of
-- that home, which is how a subscriber learns about a newly created or removed
-- calendar. Removal also drops any subscription registered against the
-- collection itself: resource_id is polymorphic, so there is no FK to cascade.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION push_on_collection_membership()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM push_enqueue(
            push_home_resource_type(NEW.collection_type),
            NEW.owner_principal_id, 'content', NULL
        );
        RETURN NULL;
    END IF;

    PERFORM push_enqueue(
        push_home_resource_type(OLD.collection_type),
        OLD.owner_principal_id, 'content', NULL
    );

    IF TG_OP = 'DELETE' THEN
        DELETE FROM push_subscription
        WHERE resource_type = 'collection' AND resource_id = OLD.id;
    END IF;

    RETURN NULL;
END;
$$;
--> statement-breakpoint

CREATE TRIGGER push_after_collection_membership
AFTER INSERT OR DELETE ON dav_collection
FOR EACH ROW EXECUTE FUNCTION push_on_collection_membership();
--> statement-breakpoint

CREATE TRIGGER push_after_collection_soft_delete
AFTER UPDATE OF deleted_at ON dav_collection
FOR EACH ROW
WHEN (OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
EXECUTE FUNCTION push_on_collection_membership();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Property updates on a collection (section 3.1.2)
--
-- The WHEN clause naming individual columns is load-bearing. A bare AFTER
-- UPDATE would also fire on every synctoken bump, turning each content change
-- into a spurious property notification - exactly what section 3.1.2 warns
-- against for properties that move on content updates. updated_at, synctoken
-- and slug are excluded for the same reason.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION push_on_collection_props()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM push_enqueue('collection', NEW.id, 'property', NULL);
    RETURN NULL;
END;
$$;
--> statement-breakpoint

CREATE TRIGGER push_after_collection_props
AFTER UPDATE ON dav_collection
FOR EACH ROW
WHEN (
    OLD.display_name IS DISTINCT FROM NEW.display_name
    OR OLD.description IS DISTINCT FROM NEW.description
    OR OLD.timezone_tzid IS DISTINCT FROM NEW.timezone_tzid
    OR OLD.client_properties IS DISTINCT FROM NEW.client_properties
    OR OLD.schedule_transp IS DISTINCT FROM NEW.schedule_transp
    OR OLD.schedule_default_calendar_id IS DISTINCT FROM NEW.schedule_default_calendar_id
    OR OLD.sort_order IS DISTINCT FROM NEW.sort_order
    OR OLD.supported_components IS DISTINCT FROM NEW.supported_components
)
EXECUTE FUNCTION push_on_collection_props();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Property updates on a principal, and cleanup of subscriptions registered
-- against a principal or one of its homes (again, no FK to cascade).
-- Subscriptions *owned by* the principal are removed by the FK on
-- push_subscription.owner_principal_id.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION push_on_principal_props()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM push_enqueue('principal', NEW.id, 'property', NULL);
    RETURN NULL;
END;
$$;
--> statement-breakpoint

CREATE TRIGGER push_after_principal_props
AFTER UPDATE ON principal
FOR EACH ROW
WHEN (
    OLD.display_name IS DISTINCT FROM NEW.display_name
    OR OLD.client_properties IS DISTINCT FROM NEW.client_properties
)
EXECUTE FUNCTION push_on_principal_props();
--> statement-breakpoint

CREATE OR REPLACE FUNCTION push_on_principal_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    DELETE FROM push_subscription
    WHERE resource_id = OLD.id
      AND (resource_type = 'principal' OR resource_type LIKE 'home-%');
    RETURN NULL;
END;
$$;
--> statement-breakpoint

CREATE TRIGGER push_after_principal_delete
AFTER DELETE ON principal
FOR EACH ROW EXECUTE FUNCTION push_on_principal_delete();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Property updates driven by an ACL change (section 5 lists access permissions
-- among the properties a client subscribes to). dav_acl addresses its target
-- polymorphically; instance and virtual resources are not push-capable, so
-- only collection and principal rows enqueue.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION push_on_acl_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_resource_type text;
    v_resource_id uuid;
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_resource_type := OLD.resource_type;
        v_resource_id := OLD.resource_id;
    ELSE
        v_resource_type := NEW.resource_type;
        v_resource_id := NEW.resource_id;
    END IF;

    IF v_resource_type NOT IN ('collection', 'principal') THEN
        RETURN NULL;
    END IF;

    PERFORM push_enqueue(v_resource_type, v_resource_id, 'property', NULL);
    RETURN NULL;
END;
$$;
--> statement-breakpoint

CREATE TRIGGER push_after_acl_change
AFTER INSERT OR UPDATE OR DELETE ON dav_acl
FOR EACH ROW EXECUTE FUNCTION push_on_acl_change();
