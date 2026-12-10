#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
# SPDX-License-Identifier: AGPL-3.0-or-later

# iMIP end-to-end harness: a throwaway Postgres, GreenMail (SMTP + IMAP, any
# user, no auth) and the server from this working tree with mail and LMTP on.
#
#   ./run.sh up       start everything, leave it running
#   ./run.sh test     run driver.py against a running stack
#   ./run.sh restart  migrate and restart the server only
#   ./run.sh down     stop what `up` started
#   ./run.sh all      up, test, down

set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
state="$here/.state"

PG_PORT="${PG_PORT:-55436}"
SMTP_PORT="${SMTP_PORT:-33025}"
IMAP_PORT="${IMAP_PORT:-33143}"
HTTP_PORT="${HTTP_PORT:-39390}"
LMTP_PORT="${LMTP_PORT:-32424}"

export PG_PORT SMTP_PORT IMAP_PORT HTTP_PORT LMTP_PORT

env_file() {
	cat <<EOF
DATABASE_URL=postgresql://shuriken:shuriken@127.0.0.1:${PG_PORT}/shuriken
PORT=${HTTP_PORT}
LOG_LEVEL=Info
NODE_ENV=development
METRICS_ENABLED=false
BASIC_AUTH_ENABLED=true
ADMIN_EMAIL=organizer@shuriken.test
ADMIN_PASSWORD=organizerpass1
ADMIN_SLUG=organizer
MAIL_ENABLED=true
SMTP_HOST=127.0.0.1
SMTP_PORT=${SMTP_PORT}
SMTP_SECURITY=none
SMTP_FROM_ADDRESS=calendar@shuriken.test
SMTP_FROM_NAME=Shuriken
LMTP_ENABLED=true
LMTP_HOST=127.0.0.1
LMTP_PORT=${LMTP_PORT}
EOF
}

up() {
	mkdir -p "$state"
	env_file >"$state/server.env"

	podman run -d --rm \
		-e POSTGRES_USER=shuriken -e POSTGRES_PASSWORD=shuriken -e POSTGRES_DB=shuriken \
		-p "127.0.0.1:${PG_PORT}:5432" \
		docker.io/library/postgres:18-alpine >"$state/pg.cid"
	podman run -d --rm \
		-e "GREENMAIL_OPTS=-Dgreenmail.setup.test.smtp -Dgreenmail.setup.test.imap -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.auth.disabled" \
		-p "127.0.0.1:${SMTP_PORT}:3025" -p "127.0.0.1:${IMAP_PORT}:3143" \
		docker.io/greenmail/standalone:2.1.2 >"$state/mail.cid"

	for _ in $(seq 1 60); do
		podman exec "$(cat "$state/pg.cid")" pg_isready -U shuriken -d shuriken >/dev/null 2>&1 && break
		sleep 1
	done

	(cd "$repo" && deno run -A --env-file="$state/server.env" drizzle-kit migrate) >"$state/migrate.log" 2>&1

	(cd "$repo" && exec deno run --allow-net --allow-env --allow-read --allow-sys \
		--env-file="$state/server.env" src/index.ts) >"$state/server.log" 2>&1 &
	echo $! >"$state/server.pid"

	for _ in $(seq 1 60); do
		curl -sf -o /dev/null "http://127.0.0.1:${HTTP_PORT}/.well-known/caldav" && return 0
		curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${HTTP_PORT}/dav/" | grep -q '^[234]' && return 0
		sleep 1
	done
	echo "server did not come up; see $state/server.log" >&2
	return 1
}

down() {
	[ -f "$state/server.pid" ] && kill "$(cat "$state/server.pid")" 2>/dev/null || true
	for f in pg.cid mail.cid; do
		[ -f "$state/$f" ] && podman stop -t 2 "$(cat "$state/$f")" >/dev/null 2>&1 || true
	done
	rm -f "$state"/*.pid "$state"/*.cid
}

# Migrate and restart only the server, keeping the databases
restart() {
	[ -f "$state/server.pid" ] && kill "$(cat "$state/server.pid")" 2>/dev/null || true
	(cd "$repo" && deno run -A --env-file="$state/server.env" drizzle-kit migrate) >"$state/migrate.log" 2>&1
	(cd "$repo" && exec deno run --allow-net --allow-env --allow-read --allow-sys \
		--env-file="$state/server.env" src/index.ts) >"$state/server.log" 2>&1 &
	echo $! >"$state/server.pid"
	for _ in $(seq 1 60); do
		curl -s -o /dev/null "http://127.0.0.1:${HTTP_PORT}/dav/" && return 0
		sleep 1
	done
	return 1
}

case "${1:-all}" in
up) up ;;
restart) restart ;;
down) down ;;
test) python3 -I "$here/driver.py" ;;
all)
	trap down EXIT
	up
	python3 -I "$here/driver.py"
	;;
*)
	echo "usage: $0 up|test|down|all" >&2
	exit 64
	;;
esac
