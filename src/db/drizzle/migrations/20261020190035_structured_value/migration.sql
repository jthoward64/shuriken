-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

ALTER TABLE "dav_property" DROP CONSTRAINT "chk_dav_property_value_matches_type", ADD CONSTRAINT "chk_dav_property_value_matches_type" CHECK ((((value_text IS NULL) OR (value_type = ANY (ARRAY['TEXT'::text, 'DURATION'::text, 'URI'::text, 'UTC_OFFSET'::text, 'TIME'::text, 'DATE_AND_OR_TIME'::text, 'RECUR'::text, 'CAL_ADDRESS'::text, 'PERIOD'::text]))) AND ((value_int IS NULL) OR (value_type = 'INTEGER'::text)) AND ((value_float IS NULL) OR (value_type = 'FLOAT'::text)) AND ((value_bool IS NULL) OR (value_type = 'BOOLEAN'::text)) AND ((value_date IS NULL) OR (value_type = 'DATE'::text)) AND ((value_tstz IS NULL) OR (value_type = 'DATE_TIME'::text)) AND ((value_plain_datetime IS NULL) OR (value_type = 'PLAIN_DATE_TIME'::text)) AND ((value_bytes IS NULL) OR (value_type = 'BINARY'::text)) AND ((value_json IS NULL) OR (value_type = ANY (ARRAY['JSON'::text, 'STRUCTURED'::text]))) AND ((value_text_array IS NULL) OR (value_type = ANY (ARRAY['TEXT_LIST'::text, 'PERIOD_LIST'::text]))) AND ((value_date_array IS NULL) OR (value_type = 'DATE_LIST'::text)) AND ((value_datetime_list IS NULL) OR (value_type = 'DATE_TIME_LIST'::text)) AND ((value_interval IS NULL) OR (value_type = ANY (ARRAY['DURATION_INTERVAL'::text, 'UTC_OFFSET_INTERVAL'::text])))));--> statement-breakpoint
ALTER TABLE "dav_property" DROP CONSTRAINT "dav_property_value_type_check", ADD CONSTRAINT "dav_property_value_type_check" CHECK ((value_type = ANY (ARRAY['TEXT'::text, 'INTEGER'::text, 'FLOAT'::text, 'BOOLEAN'::text, 'DATE'::text, 'DATE_TIME'::text, 'PLAIN_DATE_TIME'::text, 'DURATION'::text, 'URI'::text, 'BINARY'::text, 'JSON'::text, 'TEXT_LIST'::text, 'STRUCTURED'::text, 'DATE_LIST'::text, 'DATE_TIME_LIST'::text, 'DURATION_INTERVAL'::text, 'UTC_OFFSET'::text, 'UTC_OFFSET_INTERVAL'::text, 'PERIOD'::text, 'PERIOD_LIST'::text, 'TIME'::text, 'DATE_AND_OR_TIME'::text, 'RECUR'::text, 'CAL_ADDRESS'::text])));--> statement-breakpoint

-- Field i (0-based) of a STRUCTURED value_json, its values joined by ','
CREATE OR REPLACE FUNCTION structured_field_text(v JSONB, i INTEGER)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT string_agg(e, ',' ORDER BY o)
    FROM jsonb_array_elements_text(v -> i) WITH ORDINALITY AS t(e, o)
$$;
--> statement-breakpoint

-- Every field of a STRUCTURED value_json joined by ';', each field's values by ','
CREATE OR REPLACE FUNCTION structured_text(v JSONB)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT string_agg(COALESCE(structured_field_text(v, i - 1), ''), ';' ORDER BY i)
    FROM generate_series(1, jsonb_array_length(v)) AS i
$$;
--> statement-breakpoint

-- Structured properties held as TEXT with joined fields move to fields of values in value_json
UPDATE dav_property p
SET value_type = 'STRUCTURED',
    value_json = COALESCE(
        (
            SELECT jsonb_agg(
                to_jsonb(CASE WHEN f = '' THEN ARRAY[''] ELSE string_to_array(f, ',') END)
                ORDER BY i
            )
            FROM unnest(string_to_array(p.value_text, ';')) WITH ORDINALITY AS t(f, i)
        ),
        '[[""]]'::jsonb
    ),
    value_text = NULL
FROM dav_component c
JOIN dav_entity e ON e.id = c.entity_id
WHERE p.component_id = c.id
  AND p.value_type = 'TEXT'
  AND (
    (e.entity_type = 'vcard' AND p.name IN ('N', 'ADR', 'ORG', 'GENDER', 'CLIENTPIDMAP'))
    OR (e.entity_type = 'icalendar' AND p.name IN ('REQUEST-STATUS', 'GEO'))
  );
--> statement-breakpoint

CREATE OR REPLACE FUNCTION maintain_card_index_on_instance_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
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
    WHERE entity_id = v_entity_id AND name = 'VCARD' AND deleted_at IS NULL
    LIMIT 1;

    IF v_comp_id IS NULL THEN
        RETURN NEW;
    END IF;

    SELECT value_text INTO v_uid FROM dav_property
    WHERE component_id = v_comp_id AND name = 'UID' AND deleted_at IS NULL LIMIT 1;

    SELECT value_text INTO v_fn FROM dav_property
    WHERE component_id = v_comp_id AND name = 'FN' AND deleted_at IS NULL LIMIT 1;

    SELECT value_json INTO v_n FROM dav_property
    WHERE component_id = v_comp_id AND name = 'N' AND deleted_at IS NULL LIMIT 1;

    SELECT structured_text(value_json) INTO v_org FROM dav_property
    WHERE component_id = v_comp_id AND name = 'ORG' AND deleted_at IS NULL LIMIT 1;

    SELECT value_text INTO v_title FROM dav_property
    WHERE component_id = v_comp_id AND name = 'TITLE' AND deleted_at IS NULL LIMIT 1;

    -- BDAY may land in value_text (partial dates like "--MM-DD", date-times,
    -- raw strings) or in value_date (full ISO dates that decoded cleanly).
    -- Coalesce both, casting value_date back to text for normalisation.
    SELECT COALESCE(value_text, to_char(value_date, 'YYYY-MM-DD'))
    INTO v_bday_raw
    FROM dav_property
    WHERE component_id = v_comp_id AND name = 'BDAY' AND deleted_at IS NULL LIMIT 1;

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
          AND deleted_at IS NULL
          AND (name = 'PHOTO' OR name LIKE '%.PHOTO')
    ) INTO v_has_photo;

    SELECT COALESCE(jsonb_agg(value_text ORDER BY ordinal), '[]'::jsonb) INTO v_emails
    FROM dav_property
    WHERE component_id = v_comp_id AND name = 'EMAIL' AND deleted_at IS NULL;

    SELECT COALESCE(jsonb_agg(value_text ORDER BY ordinal), '[]'::jsonb) INTO v_phones
    FROM dav_property
    WHERE component_id = v_comp_id AND name = 'TEL' AND deleted_at IS NULL;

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
$$;
