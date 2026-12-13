-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

-- Component trees are deleted outright, so the index triggers no longer filter on their deleted_at
CREATE OR REPLACE FUNCTION public.maintain_cal_index_on_instance_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    v_entity_id UUID;
    v_entity_type TEXT;
BEGIN
    v_entity_id := COALESCE(NEW.entity_id, OLD.entity_id);

    SELECT entity_type INTO v_entity_type
    FROM dav_entity WHERE id = v_entity_id;

    IF v_entity_type IS DISTINCT FROM 'icalendar' THEN
        RETURN NEW;
    END IF;

    -- Remove stale index entries for this entity
    DELETE FROM cal_index WHERE entity_id = v_entity_id;

    -- Skip re-indexing if instance is soft-deleted
    IF TG_OP = 'UPDATE' AND NEW.deleted_at IS NOT NULL THEN
        RETURN NEW;
    END IF;

    -- Rebuild from current non-deleted component tree
    INSERT INTO cal_index (
        entity_id,
        component_id,
        component_type,
        uid,
        dtstart_utc,
        dtend_utc,
        all_day,
        rrule_text,
        rrule_until_utc,
        rrule_freq,
        rrule_interval,
        metadata
    )
    SELECT
        comp.entity_id,
        comp.id,
        comp.name,
        uid_prop.value_text,
        CASE
            WHEN dtstart_prop.value_type = 'DATE_TIME' THEN dtstart_prop.value_tstz
            WHEN dtstart_prop.value_type = 'DATE'
                THEN (dtstart_prop.value_date || 'T00:00:00Z')::timestamptz
            WHEN dtstart_prop.value_type = 'PLAIN_DATE_TIME'
                THEN (dtstart_prop.value_plain_datetime AT TIME ZONE 'UTC')
            ELSE NULL
        END,
        CASE
            WHEN dtend_prop.value_type = 'DATE_TIME' THEN dtend_prop.value_tstz
            WHEN dtend_prop.value_type = 'DATE'
                THEN (dtend_prop.value_date || 'T00:00:00Z')::timestamptz
            WHEN dtend_prop.value_type = 'PLAIN_DATE_TIME'
                THEN (dtend_prop.value_plain_datetime AT TIME ZONE 'UTC')
            ELSE NULL
        END,
        (dtstart_prop.value_type = 'DATE'),
        rrule_prop.value_text,
        -- rrule_until_utc: extract UNTIL from RRULE text.
        --
        -- `to_timestamp(...)` reads its input in the *session* timezone and
        -- returns timestamptz, so the previous `to_timestamp(...) AT TIME ZONE
        -- 'UTC'` applied the session offset twice and stored a value up to 28
        -- hours out on any server whose Postgres TimeZone was not UTC. Casting
        -- to a naive `timestamp` first discards that offset and recovers the
        -- digits as written; `AT TIME ZONE 'UTC'` then reads them as UTC. The
        -- result is identical whatever the session timezone is.
        CASE
            WHEN rrule_prop.value_text IS NULL THEN NULL
            WHEN rrule_prop.value_text ~ 'UNTIL=\d{8}T\d{6}Z'
                THEN to_timestamp(
                    (regexp_match(rrule_prop.value_text, 'UNTIL=(\d{8}T\d{6})Z'))[1],
                    'YYYYMMDD"T"HH24MISS'
                )::timestamp AT TIME ZONE 'UTC'
            -- Floating UNTIL (RFC 5545 section 3.3.10 form 1: no trailing Z).
            -- This server emits one whenever DTSTART is floating, so leaving it
            -- NULL would stop the pre-filter narrowing its own recurring events.
            -- Reading it as UTC puts it within one UTC offset of the instant it
            -- really names, and zonePaddedRange already widens the queried
            -- window by more than the largest offset whenever the resolution
            -- zone is not UTC, so the clause stays a superset.
            WHEN rrule_prop.value_text ~ 'UNTIL=\d{8}T\d{6}(?!Z)'
                THEN to_timestamp(
                    (regexp_match(rrule_prop.value_text, 'UNTIL=(\d{8}T\d{6})'))[1],
                    'YYYYMMDD"T"HH24MISS'
                )::timestamp AT TIME ZONE 'UTC'
            WHEN rrule_prop.value_text ~ 'UNTIL=\d{8}(?!T)'
                THEN to_timestamp(
                    (regexp_match(rrule_prop.value_text, 'UNTIL=(\d{8})'))[1],
                    'YYYYMMDD'
                )::timestamp AT TIME ZONE 'UTC'
            ELSE NULL
        END,
        -- rrule_freq: extract FREQ=<value>
        CASE WHEN rrule_prop.value_text IS NOT NULL
            THEN (regexp_match(rrule_prop.value_text, 'FREQ=([A-Z]+)'))[1]
            ELSE NULL
        END,
        -- rrule_interval: extract INTERVAL=<n>, default 1 when RRULE present
        CASE WHEN rrule_prop.value_text IS NOT NULL
            THEN COALESCE(
                (regexp_match(rrule_prop.value_text, 'INTERVAL=(\d+)'))[1]::smallint,
                1
            )
            ELSE NULL
        END,
        jsonb_build_object(
            'summary',     summary_prop.value_text,
            'location',    location_prop.value_text,
            'description', description_prop.value_text
        )
    FROM dav_component comp
    LEFT JOIN dav_property uid_prop
        ON uid_prop.component_id = comp.id
        AND uid_prop.name = 'UID'
    LEFT JOIN dav_property dtstart_prop
        ON dtstart_prop.component_id = comp.id
        AND dtstart_prop.name = 'DTSTART'
    LEFT JOIN dav_property dtend_prop
        ON dtend_prop.component_id = comp.id
        AND dtend_prop.name = 'DTEND'
    LEFT JOIN dav_property rrule_prop
        ON rrule_prop.component_id = comp.id
        AND rrule_prop.name = 'RRULE'
    LEFT JOIN dav_property summary_prop
        ON summary_prop.component_id = comp.id
        AND summary_prop.name = 'SUMMARY'
    LEFT JOIN dav_property location_prop
        ON location_prop.component_id = comp.id
        AND location_prop.name = 'LOCATION'
    LEFT JOIN dav_property description_prop
        ON description_prop.component_id = comp.id
        AND description_prop.name = 'DESCRIPTION'
    WHERE comp.entity_id = v_entity_id
      AND comp.name IN ('VEVENT', 'VTODO', 'VJOURNAL', 'VFREEBUSY');

    RETURN NEW;
END;
$function$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.maintain_card_index_on_instance_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    v_entity_id UUID;
    v_entity_type TEXT;
    v_comp_id UUID;
    v_uid TEXT;
    v_fn TEXT;
    v_n JSONB;
    v_org TEXT;
    v_title TEXT;
    v_bday_raw TEXT;
    v_bday TEXT;
    v_has_photo BOOLEAN;
    v_emails JSONB;
    v_phones JSONB;
BEGIN
    v_entity_id := COALESCE(NEW.entity_id, OLD.entity_id);

    SELECT entity_type INTO v_entity_type
    FROM dav_entity WHERE id = v_entity_id;

    IF v_entity_type IS DISTINCT FROM 'vcard' THEN
        RETURN NEW;
    END IF;

    DELETE FROM card_index WHERE entity_id = v_entity_id;

    IF TG_OP = 'UPDATE' AND NEW.deleted_at IS NOT NULL THEN
        RETURN NEW;
    END IF;

    SELECT id INTO v_comp_id
    FROM dav_component
    WHERE entity_id = v_entity_id AND name = 'VCARD'
    LIMIT 1;

    IF v_comp_id IS NULL THEN
        RETURN NEW;
    END IF;

    SELECT value_text INTO v_uid FROM dav_property
    WHERE component_id = v_comp_id AND name = 'UID' LIMIT 1;

    SELECT value_text INTO v_fn FROM dav_property
    WHERE component_id = v_comp_id AND name = 'FN' LIMIT 1;

    SELECT value_json INTO v_n FROM dav_property
    WHERE component_id = v_comp_id AND name = 'N' LIMIT 1;

    SELECT structured_text(value_json) INTO v_org FROM dav_property
    WHERE component_id = v_comp_id AND name = 'ORG' LIMIT 1;

    SELECT value_text INTO v_title FROM dav_property
    WHERE component_id = v_comp_id AND name = 'TITLE' LIMIT 1;

    -- BDAY may land in value_text (partial dates like "--MM-DD", date-times,
    -- raw strings) or in value_date (full ISO dates that decoded cleanly).
    -- Coalesce both, casting value_date back to text for normalisation.
    SELECT COALESCE(value_text, to_char(value_date, 'YYYY-MM-DD'))
    INTO v_bday_raw
    FROM dav_property
    WHERE component_id = v_comp_id AND name = 'BDAY' LIMIT 1;

    -- Normalise BDAY to a canonical form. Substring slicing keeps this
    -- pure SQL — no regex backtracking.
    IF v_bday_raw IS NULL OR v_bday_raw = '' THEN
        v_bday := NULL;
    ELSIF v_bday_raw ~ '^\d{8}$' THEN
        v_bday := substr(v_bday_raw, 1, 4) || '-' ||
                  substr(v_bday_raw, 5, 2) || '-' ||
                  substr(v_bday_raw, 7, 2);
    ELSIF v_bday_raw ~ '^\d{4}-\d{2}-\d{2}' THEN
        v_bday := substr(v_bday_raw, 1, 10);
    ELSIF v_bday_raw ~ '^--\d{4}$' THEN
        v_bday := '--' || substr(v_bday_raw, 3, 2) || '-' || substr(v_bday_raw, 5, 2);
    ELSIF v_bday_raw ~ '^--\d{2}-\d{2}$' THEN
        v_bday := v_bday_raw;
    ELSE
        v_bday := lower(v_bday_raw);
    END IF;

    -- Presence-only photo flag: true iff a live PHOTO property exists, whether
    -- plain (`PHOTO`) or group-scoped (`item1.PHOTO`). We never read the value
    -- (it may be a multi-hundred-KB base64 data: URI).
    SELECT EXISTS(
        SELECT 1 FROM dav_property
        WHERE component_id = v_comp_id
         
          AND (name = 'PHOTO' OR name LIKE '%.PHOTO')
    ) INTO v_has_photo;

    SELECT COALESCE(jsonb_agg(value_text ORDER BY ordinal), '[]'::jsonb) INTO v_emails
    FROM dav_property
    WHERE component_id = v_comp_id AND name = 'EMAIL';

    SELECT COALESCE(jsonb_agg(value_text ORDER BY ordinal), '[]'::jsonb) INTO v_phones
    FROM dav_property
    WHERE component_id = v_comp_id AND name = 'TEL';

    INSERT INTO card_index (entity_id, uid, fn, data)
    VALUES (
        v_entity_id,
        v_uid,
        v_fn,
        jsonb_build_object(
            'n_family',  COALESCE(structured_field_text(v_n, 0), ''),
            'n_given',   COALESCE(structured_field_text(v_n, 1), ''),
            'org',       COALESCE(v_org, ''),
            'title',     COALESCE(v_title, ''),
            'bday',      v_bday,
            'has_photo', v_has_photo,
            'emails',    v_emails,
            'phones',    v_phones
        )
    );

    RETURN NEW;
END;
$function$;--> statement-breakpoint

DROP INDEX "idx_dav_component_deleted_at";--> statement-breakpoint
DROP INDEX "idx_dav_parameter_deleted_at";--> statement-breakpoint
DROP INDEX "idx_dav_property_deleted_at";--> statement-breakpoint
ALTER TABLE "dav_component" DROP COLUMN "deleted_at";--> statement-breakpoint
ALTER TABLE "dav_parameter" DROP COLUMN "deleted_at";--> statement-breakpoint
ALTER TABLE "dav_property" DROP COLUMN "deleted_at";
