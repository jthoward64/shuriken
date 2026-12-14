-- SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
-- SPDX-License-Identifier: AGPL-3.0-or-later

-- digesta1 = md5("<user>:BaikalDAV:<user>-bench-pw")
INSERT INTO users (username, digesta1) VALUES
    ('alice', '7b2a391dcdcf4379107d66c7a2489bf7'),
    ('bob', '72cefd4349b523f4557d38fb8b09ada2');
INSERT INTO principals (uri, email, displayname) VALUES
    ('principals/alice', 'alice@example.com', 'Alice'),
    ('principals/bob', 'bob@example.com', 'Bob');
