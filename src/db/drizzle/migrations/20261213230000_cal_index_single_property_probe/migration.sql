-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

CREATE OR REPLACE FUNCTION public.maintain_cal_index_on_instance_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SET plan_cache_mode = force_generic_plan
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
        props.uid,
        props.dtstart_utc,
        props.dtend_utc,
        props.all_day,
        props.rrule_text,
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
            WHEN props.rrule_text IS NULL THEN NULL
            WHEN props.rrule_text ~ 'UNTIL=\d{8}T\d{6}Z'
                THEN to_timestamp(
                    (regexp_match(props.rrule_text, 'UNTIL=(\d{8}T\d{6})Z'))[1],
                    'YYYYMMDD"T"HH24MISS'
                )::timestamp AT TIME ZONE 'UTC'
            -- Floating UNTIL (RFC 5545 section 3.3.10 form 1: no trailing Z).
            -- This server emits one whenever DTSTART is floating, so leaving it
            -- NULL would stop the pre-filter narrowing its own recurring events.
            -- Reading it as UTC puts it within one UTC offset of the instant it
            -- really names, and zonePaddedRange already widens the queried
            -- window by more than the largest offset whenever the resolution
            -- zone is not UTC, so the clause stays a superset.
            WHEN props.rrule_text ~ 'UNTIL=\d{8}T\d{6}(?!Z)'
                THEN to_timestamp(
                    (regexp_match(props.rrule_text, 'UNTIL=(\d{8}T\d{6})'))[1],
                    'YYYYMMDD"T"HH24MISS'
                )::timestamp AT TIME ZONE 'UTC'
            WHEN props.rrule_text ~ 'UNTIL=\d{8}(?!T)'
                THEN to_timestamp(
                    (regexp_match(props.rrule_text, 'UNTIL=(\d{8})'))[1],
                    'YYYYMMDD'
                )::timestamp AT TIME ZONE 'UTC'
            ELSE NULL
        END,
        -- rrule_freq: extract FREQ=<value>
        CASE WHEN props.rrule_text IS NOT NULL
            THEN (regexp_match(props.rrule_text, 'FREQ=([A-Z]+)'))[1]
            ELSE NULL
        END,
        -- rrule_interval: extract INTERVAL=<n>, default 1 when RRULE present
        CASE WHEN props.rrule_text IS NOT NULL
            THEN COALESCE(
                (regexp_match(props.rrule_text, 'INTERVAL=(\d+)'))[1]::smallint,
                1
            )
            ELSE NULL
        END,
        jsonb_build_object(
            'summary',     props.summary,
            'location',    props.location,
            'description', props.description
        )
    FROM dav_component comp
    -- One probe per component; a repeated property contributes its first occurrence
    CROSS JOIN LATERAL (
        SELECT
            (array_agg(value_text ORDER BY ordinal, id) FILTER (WHERE name = 'UID'))[1] AS uid,
            (array_agg(CASE value_type
                WHEN 'DATE_TIME' THEN value_tstz
                WHEN 'DATE' THEN (value_date || 'T00:00:00Z')::timestamptz
                WHEN 'PLAIN_DATE_TIME' THEN value_plain_datetime AT TIME ZONE 'UTC'
            END ORDER BY ordinal, id) FILTER (WHERE name = 'DTSTART'))[1] AS dtstart_utc,
            (array_agg(CASE value_type
                WHEN 'DATE_TIME' THEN value_tstz
                WHEN 'DATE' THEN (value_date || 'T00:00:00Z')::timestamptz
                WHEN 'PLAIN_DATE_TIME' THEN value_plain_datetime AT TIME ZONE 'UTC'
            END ORDER BY ordinal, id) FILTER (WHERE name = 'DTEND'))[1] AS dtend_utc,
            (array_agg(value_type = 'DATE' ORDER BY ordinal, id) FILTER (WHERE name = 'DTSTART'))[1] AS all_day,
            (array_agg(value_text ORDER BY ordinal, id) FILTER (WHERE name = 'RRULE'))[1] AS rrule_text,
            (array_agg(value_text ORDER BY ordinal, id) FILTER (WHERE name = 'SUMMARY'))[1] AS summary,
            (array_agg(value_text ORDER BY ordinal, id) FILTER (WHERE name = 'LOCATION'))[1] AS location,
            (array_agg(value_text ORDER BY ordinal, id) FILTER (WHERE name = 'DESCRIPTION'))[1] AS description
        FROM dav_property
        WHERE component_id = comp.id
          AND name IN ('UID', 'DTSTART', 'DTEND', 'RRULE', 'SUMMARY', 'LOCATION', 'DESCRIPTION')
    ) props
    WHERE comp.entity_id = v_entity_id
      AND comp.name IN ('VEVENT', 'VTODO', 'VJOURNAL', 'VFREEBUSY');

    RETURN NEW;
END;
$function$;
