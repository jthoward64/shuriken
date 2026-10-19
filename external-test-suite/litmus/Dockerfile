# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
# SPDX-License-Identifier: AGPL-3.0-or-later

# WebDAV litmus — base WebDAV (RFC 4918) protocol tester.
# Installed from Debian's packaged build (no compiling neon ourselves).
FROM debian:bookworm-slim

RUN apt-get update \
	&& apt-get install -y --no-install-recommends litmus diffutils \
	&& rm -rf /var/lib/apt/lists/*

WORKDIR /suite
# run.sh is provided via the bind mount (see docker-compose.yml).
CMD ["sh", "/suite/run.sh"]
