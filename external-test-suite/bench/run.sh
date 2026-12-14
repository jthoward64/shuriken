#!/bin/sh

# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
# SPDX-License-Identifier: AGPL-3.0-or-later

# Usage: run.sh [server...]   (default: all five)
#
# Benchmarks the servers one at a time: up -> bootstrap -> seed -> every
# scenario x size x concurrency -> down -v, so only one stack is ever resident.
# A server that aborts, or has any failed seed/scenario, is listed in
# results/FAILED and the run moves on.
#
# Env: SIZES (default "100 1000 10000"), VUS (default "1 8 32"),
#      DURATION (per constant-load run, default 20s), WARMUP (default 3s),
#      SCENARIOS (default all)
set -eu
cd "$(dirname "$0")"

SERVERS=${*:-shuriken radicale baikal sabredav rustical}
SIZES=${SIZES:-100 1000 10000}
VUS=${VUS:-1 8 32}
DURATION=${DURATION:-20s}
WARMUP=${WARMUP:-3s}

# Read-only scenarios see seed-*-<size>; writes use the smallest size since they don't read the dataset
READS="get propfind_d1 query_range query_expand multiget sync_initial card_get card_query card_multiget card_sync_initial"
WRITES="create edit delete move recur_override sync_incr card_create card_edit card_delete"
SCENARIOS=${SCENARIOS:-$READS $WRITES}

mkdir -p results
{
	echo "date: $(date -Is)"
	echo "shuriken: $(git -C ../.. describe --tags --always --dirty)"
	echo "k6: $(mise exec -- k6 version)"
	echo "sizes: $SIZES  vus: $VUS  duration: $DURATION  warmup: $WARMUP"
} > results/meta.txt

port_of() {
	case "$1" in
	shuriken) echo 18001 ;; radicale) echo 18002 ;; baikal) echo 18003 ;; sabredav) echo 18004 ;; rustical) echo 18005 ;;
	esac
}

# Not every image has a healthcheck, so `up --wait` can return before the port answers
wait_http() {
	for _ in $(seq 120); do
		[ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$(port_of "$1")/")" != 000 ] && return 0
		sleep 0.5
	done
	echo "!! $1 did not answer on $(port_of "$1")" >&2
	return 1
}

bench_server() {
	server=$1
	out=results/$server
	compose() { docker compose --profile "$server" "$@"; }

	sampler=
	cleanup() {
		[ -n "$sampler" ] && kill "$sampler" 2>/dev/null
		compose down -v >&2 2>&1 || true
	}
	trap cleanup EXIT

	compose up -d --build --wait --wait-timeout 180 >&2
	wait_http "$server"
	compose images --format '{{.Repository}}:{{.Tag}} {{.ID}}' >> results/meta.txt 2>/dev/null || true
	eval "$(./bootstrap.sh "$server")"

	while :; do
		compose stats --no-stream --format "$(date +%s)\t{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}" 2>/dev/null
		sleep 5
	done > "$out/stats.tsv" &
	sampler=$!

	seeded=
	for size in $SIZES; do
		echo "--- $server: seeding $size"
		if SERVER=$server SIZE=$size mise exec -- k6 run --quiet k6/seed.js; then
			seeded="$seeded $size"
		else
			echo "!! $server: seeding $size failed; its read scenarios are skipped"
		fi
	done

	for scenario in $SCENARIOS; do
		case " $READS " in *" $scenario "*) sizes=$seeded ;; *) sizes=$(echo "$SIZES" | awk '{print $1}') ;; esac
		for size in $sizes; do
			for vus in $VUS; do
				# server may be restarting after a crash
				wait_http "$server" || true
				SERVER=$server SCENARIO=$scenario SIZE=$size VUS=$vus DURATION=$DURATION WARMUP=$WARMUP \
					OUT="$out/$scenario-s$size-c$vus.json" \
					mise exec -- k6 run --quiet k6/bench.js || echo "!! $server $scenario s$size c$vus: k6 exited $?"
			done
		done
	done
}

for server in $SERVERS; do
	echo "=== $server $(date -Is)"
	mkdir -p "results/$server"
	rm -f "results/$server/complete"
	( bench_server "$server"; touch "results/$server/complete" ) 2>&1 | tee "results/$server/run.log" || true
	if [ ! -e "results/$server/complete" ] || grep -q '^!!' "results/$server/run.log"; then
		echo "$server" >> results/FAILED
	fi
done
echo "=== done $(date -Is)"
