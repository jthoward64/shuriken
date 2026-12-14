#!/bin/sh

# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
# SPDX-License-Identifier: AGPL-3.0-or-later

# Usage: bootstrap.sh <server>
#
# Creates the alice/bob accounts that can't be seeded statically and prints
# `export` lines for any per-run DAV credentials (eval in the caller).
# RustiCal's DAV auth only takes app tokens, which are random per run.
# Idempotent against a running `docker compose --profile <server> up` stack.
set -eu
cd "$(dirname "$0")"

log() { echo "[bootstrap] $*" >&2; }

case "$1" in
shuriken)
	# alice is the seeded admin; bob comes from the admin UI API
	status=$(curl -s -o /dev/null -w '%{http_code}' -u alice@example.com:alice-bench-pw \
		--data-urlencode slug=bob --data-urlencode email=bob@example.com \
		--data-urlencode displayName=Bob --data-urlencode password=bob-bench-pw \
		http://127.0.0.1:18001/ui/api/users/create)
	log "shuriken: create bob -> HTTP $status"
	;;
rustical)
	rustical() { docker compose --profile rustical exec -T rustical rustical "$@"; }
	for user in alice bob; do
		if ! rustical principals list | grep -q "^$user "; then
			echo "$user-bench-pw" | rustical principals create "$user" --password >&2
		fi
		token=$(rustical principals app-token create "$user" --name bench)
		echo "export RUSTICAL_$(echo "$user" | tr a-z A-Z)_TOKEN='$token'"
	done
	log "rustical: principals ready, app tokens issued"
	;;
radicale | baikal | sabredav) ;;
*)
	log "unknown server: $1"
	exit 2
	;;
esac
