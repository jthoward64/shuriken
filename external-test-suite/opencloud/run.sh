#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
# SPDX-License-Identifier: AGPL-3.0-or-later

# shuriken in Radicale's place behind OpenCloud's proxy: a throwaway Postgres,
# the server from this working tree trusting OpenCloud's X-Remote-User, and an
# OpenCloud container (demo users, basic auth) routing /caldav and /carddav to it.
#
#   ./run.sh up | test | down | all

set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
state="$here/.state"

PG_PORT="${PG_PORT:-55437}"
HTTP_PORT="${HTTP_PORT:-39391}"
OC_PORT="${OC_PORT:-39200}"
# The address OpenCloud's requests reach the host from (rootless podman)
OC_SOURCE="${OC_SOURCE:-192.0.0.5}"
OC_IMAGE="${OC_IMAGE:-docker.io/opencloudeu/opencloud-rolling:9.3.0}"
export PG_PORT HTTP_PORT OC_PORT

up() {
	mkdir -p "$state"
	cat >"$state/server.env" <<ENV
DATABASE_URL=postgresql://shuriken:shuriken@127.0.0.1:${PG_PORT}/shuriken
PORT=${HTTP_PORT}
LOG_LEVEL=Info
NODE_ENV=development
METRICS_ENABLED=false
BASIC_AUTH_ENABLED=true
ADMIN_EMAIL=admin@shuriken.test
ADMIN_PASSWORD=adminpass1234
TRUSTED_PROXIES=${OC_SOURCE}
REMOTE_USER_HEADER=X-Remote-User
REMOTE_USER_AUTO_PROVISION=true
ENV
	sed "s/SHURIKEN_PORT/${HTTP_PORT}/" "$here/proxy.yaml" >"$state/proxy.yaml"

	podman run -d --rm \
		-e POSTGRES_USER=shuriken -e POSTGRES_PASSWORD=shuriken -e POSTGRES_DB=shuriken \
		-p "127.0.0.1:${PG_PORT}:5432" docker.io/library/postgres:18-alpine >"$state/pg.cid"
	podman run -d --rm \
		-p "127.0.0.1:${OC_PORT}:9200" \
		-e OC_URL="https://localhost:${OC_PORT}" \
		-e OC_INSECURE=true -e PROXY_TLS=false -e PROXY_ENABLE_BASIC_AUTH=true \
		-e IDM_CREATE_DEMO_USERS=true -e IDM_ADMIN_PASSWORD=admin \
		-e OC_LOG_LEVEL=info \
		-v "$state/proxy.yaml:/etc/opencloud/proxy.yaml:Z" \
		--entrypoint /bin/sh "$OC_IMAGE" -c "opencloud init || true; opencloud server" >"$state/oc.cid"

	for _ in $(seq 1 60); do
		podman exec "$(cat "$state/pg.cid")" pg_isready -U shuriken -d shuriken >/dev/null 2>&1 && break
		sleep 1
	done
	(cd "$repo" && deno run -A --env-file="$state/server.env" drizzle-kit migrate) >"$state/migrate.log" 2>&1
	(cd "$repo" && exec deno run --allow-net --allow-env --allow-read --allow-sys \
		--env-file="$state/server.env" src/index.ts) >"$state/server.log" 2>&1 &
	echo $! >"$state/server.pid"

	for _ in $(seq 1 120); do
		code=$(curl -s -o /dev/null -w '%{http_code}' -u einstein:relativity "http://127.0.0.1:${OC_PORT}/graph/v1.0/me" || true)
		[ "$code" = 200 ] && return 0
		sleep 2
	done
	echo "OpenCloud did not come up; podman logs $(cat "$state/oc.cid")" >&2
	return 1
}

down() {
	[ -f "$state/server.pid" ] && kill "$(cat "$state/server.pid")" 2>/dev/null || true
	for f in pg.cid oc.cid; do
		[ -f "$state/$f" ] && podman stop -t 2 "$(cat "$state/$f")" >/dev/null 2>&1 || true
	done
	rm -f "$state"/*.pid "$state"/*.cid
}

case "${1:-all}" in
up) up ;;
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
