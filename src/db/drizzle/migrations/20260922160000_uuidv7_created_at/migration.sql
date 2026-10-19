-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

-- ---------------------------------------------------------------------------
-- uuidv7_created_at — the creation instant a uuidv7 primary key already encodes
--
-- Tables whose rows are keyed by uuidv7 carry no created_at column, because the
-- key is the timestamp: its leading 48 bits are milliseconds since the epoch.
-- This exposes that to SQL so a predicate can age a row without the redundant
-- column.
--
-- The first user is the WebDAV-Push invalid-subscription sweep
-- (draft-bitfire-webdav-push-00 section 4.4), which has to age a subscription
-- that has never had a successful delivery to age from - otherwise a client
-- that registers while its push service happens to be down loses the
-- registration on the first failed attempt, which is the opposite of the
-- tolerance that section asks for.
--
-- to_timestamp takes an absolute epoch value and returns timestamptz, so no
-- AT TIME ZONE conversion belongs here.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION uuidv7_created_at(id uuid)
RETURNS timestamptz
LANGUAGE sql
IMMUTABLE
STRICT
AS $$
    SELECT to_timestamp(
        (('x' || substr(replace(id::text, '-', ''), 1, 12))::bit(48)::bigint) / 1000.0
    );
$$;
