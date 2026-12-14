#!/usr/bin/env python3

# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Collate results/<server>/*.json (from run.sh) into results/SUMMARY.md."""

import json
import re
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent / "results")
SERVERS = ["shuriken", "radicale", "baikal", "sabredav", "rustical"]
# run.sh's READS then WRITES
ORDER = ("get propfind_d1 query_range query_expand multiget sync_initial card_get card_query card_multiget "
         "card_sync_initial create edit delete move recur_override sync_incr card_create card_edit card_delete").split()
UNITS = {"B": 1, "KiB": 1024, "MiB": 1024**2, "GiB": 1024**3, "kB": 1000, "MB": 1000**2, "GB": 1000**3}


def cell(r):
    if r is None:
        return ""
    lat = r.get("latency_ms")
    if not lat or not r["ok"]:
        return f"all failed ({(r['failed_rate'] or 0) * 100:.0f}%)" if r.get("failed_rate") else "no samples"
    text = f"{lat['med']:.1f} / {lat['p(95)']:.1f} ms · {r['rps']:.0f}/s"
    if r.get("failed_rate"):
        text += f" · **{r['failed_rate'] * 100:.1f}% failed**"
    return text


def peak_memory(stats):
    peaks = {}
    for line in stats.read_text().splitlines():
        parts = line.split("\t")
        if len(parts) != 4:
            continue
        m = re.match(r"([\d.]+)\s*([A-Za-z]+)", parts[3])
        if m and m.group(2) in UNITS:
            name = re.sub(r"^dav-bench-|-1$", "", parts[1])
            peaks[name] = max(peaks.get(name, 0), float(m.group(1)) * UNITS[m.group(2)])
    return peaks


def main():
    runs = defaultdict(dict)
    vus_seen, scenarios = set(), []
    for server in SERVERS:
        for f in sorted((ROOT / server).glob("*.json")):
            r = json.loads(f.read_text())
            runs[r["scenario"]][(server, r["size"], r["vus"])] = r
            vus_seen.add(r["vus"])
            if r["scenario"] not in scenarios:
                scenarios.append(r["scenario"])
    vus = sorted(vus_seen)
    scenarios.sort(key=lambda sc: ORDER.index(sc) if sc in ORDER else len(ORDER))

    out = ["# DAV benchmark results", ""]
    meta = ROOT / "meta.txt"
    if meta.exists():
        out += ["```", meta.read_text().strip(), "```", ""]
    failed = ROOT / "FAILED"
    if failed.exists():
        out += [f"**Flagged servers:** {', '.join(sorted(set(failed.read_text().split())))} (see their run.log)", ""]
    out += ["Cells are median / p95 latency and throughput of correct responses. "
            "A request with the wrong status or wrong content counts as failed. "
            "edit, card_edit and sync_incr iterations also make one untimed request "
            "(the If-Match GET or the change PUT), so their throughput is per completed op.", ""]

    for scenario in scenarios:
        out += [f"## {scenario}", "", "| server | size | " + " | ".join(f"{v} VU" for v in vus) + " |",
                "|---|---|" + "---|" * len(vus)]
        sizes = sorted({k[1] for k in runs[scenario]})
        for server in SERVERS:
            for size in sizes:
                row = [cell(runs[scenario].get((server, size, v))) for v in vus]
                if any(row):
                    out.append(f"| {server} | {size} | " + " | ".join(row) + " |")
        out.append("")

    out += ["## Peak memory", "", "| container | peak |", "|---|---|"]
    for server in SERVERS:
        stats = ROOT / server / "stats.tsv"
        if stats.exists():
            for name, peak in sorted(peak_memory(stats).items()):
                out.append(f"| {name} | {peak / 1024**2:.0f} MiB |")
    (ROOT / "SUMMARY.md").write_text("\n".join(out) + "\n")
    print(ROOT / "SUMMARY.md")


if __name__ == "__main__":
    main()
