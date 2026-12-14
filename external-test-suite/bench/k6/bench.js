// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// One timed scenario per run, against seed-{cal,card}-<SIZE> (from seed.js) or a fresh
// work collection that teardown removes.
// Read ops are validated against the deterministic fixtures, so a fast but wrong
// answer counts as a failure rather than a sample.
// Env: SERVER, SCENARIO, SIZE, VUS, DURATION (default 20s), WARMUP (untimed lead-in
// for constant-load runs, default 3s), OUT (summary JSON path)

import exec from "k6/execution";
import {
	cardMatchCount,
	event,
	recurringWithOverride,
	vcard,
	windowCount,
} from "./lib/data.js";
import { Client, multistatus, syncToken } from "./lib/dav.js";
import { server } from "./lib/servers.js";

const SERVER = __ENV.SERVER;
const SCENARIO = __ENV.SCENARIO;
const SIZE = Number(__ENV.SIZE);
const VUS = Number(__ENV.VUS || 1);
const DURATION = __ENV.DURATION || "20s";
const WARMUP = __ENV.WARMUP || "3s";
const POOL = 400;
const PER_VU = 20;

const srv = server(SERVER);
const path = (url) => url.replace(/^https?:\/\/[^/]+/u, "");
const rand = (n) => Math.floor(Math.random() * n);
const uniq = () =>
	`${exec.vu.idInTest}-${exec.vu.iterationInScenario}-${Date.now()}`;

const seconds = (d) =>
	[...d.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/gu)].reduce(
		(t, [, n, u]) => t + Number(n) * { ms: 0.001, s: 1, m: 60, h: 3600 }[u],
		0,
	);

const pad = (n) => String(n).padStart(2, "0");
const monthBounds = (m) => [Date.UTC(2026, m, 1), Date.UTC(2026, m + 1, 1)];
// Only the time-range scenarios pay for this, once per VU
const WINDOW_EXPECT = SCENARIO.startsWith("query_")
	? Array.from({ length: 12 }, (_, m) => windowCount(SIZE, ...monthBounds(m)))
	: [];

/** A random month of 2026 as [start, end, expected match count] */
function monthWindow() {
	const m = rand(12);
	const next = m === 11 ? "20270101" : `2026${pad(m + 2)}01`;
	return [`2026${pad(m + 1)}01T000000Z`, `${next}T000000Z`, WINDOW_EXPECT[m]];
}

const members = (res, ext) =>
	multistatus(res.body).filter((r) => r.href && r.href.endsWith(ext));
const withData = (res, marker) =>
	multistatus(res.body).filter((r) => r.raw.includes(marker)).length;
const distinctHrefs = (prefix, ext, n) => [
	...new Set(Array.from({ length: n }, () => `${prefix}${rand(SIZE)}${ext}`)),
];

const calQuery = (inner) =>
	`<c:calendar-query %NS%><d:prop><d:getetag/>${inner}</d:prop>` +
	`<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">` +
	`<c:time-range start="%S%" end="%E%"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;

const syncBody = (token) =>
	`<d:sync-collection %NS%><d:sync-token>${token || ""}</d:sync-token>` +
	"<d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>";

/** Seed `n` objects into a work collection from setup, sequentially */
function fill(c, url, n, kind, name) {
	for (let i = 0; i < n; i++) {
		const res =
			kind === "calendar"
				? c.put(
						`${url}${name}-${i}.ics`,
						event(i, `${url}-${i}`),
						"text/calendar",
					)
				: c.put(
						`${url}${name}-${i}.vcf`,
						vcard(i, `${url}-${i}`),
						"text/vcard",
					);
		if (res.status >= 300) throw new Error(`fill ${url}: ${res.status}`);
	}
}

function workCollection(c, home, kind) {
	const url = `${home}w-${kind}-${SCENARIO}-${Date.now()}/`;
	c.freshCollection(url, kind, `Work ${SCENARIO}`);
	return url;
}

const seedCal = (h) => `${h.calHome}seed-cal-${SIZE}/`;
const seedBook = (h) => `${h.cardHome}seed-card-${SIZE}/`;
const vuSlot = () =>
	(exec.vu.idInTest - 1) * PER_VU + (exec.vu.iterationInScenario % PER_VU);

// Per-VU state (each VU has its own JS runtime)
let vuToken = null;
let vuRev = 0;

const SCENARIOS = {
	// --- CalDAV writes ---
	create: {
		setup: (c, h) => ({ cal: workCollection(c, h.calHome, "calendar") }),
		iter: (c, d) => {
			const i = rand(100_000);
			c.put(
				`${d.cal}${uniq()}.ics`,
				event(i, `create-${uniq()}`),
				"text/calendar",
				"create",
			);
		},
	},
	edit: {
		setup: (c, h) => {
			const cal = workCollection(c, h.calHome, "calendar");
			fill(c, cal, VUS * PER_VU, "calendar", "e");
			return { cal };
		},
		iter: (c, d) => {
			const slot = vuSlot();
			const url = `${d.cal}e-${slot}.ics`;
			const etag = c.req("GET", url).headers.Etag;
			vuRev++;
			c.put(
				url,
				event(slot, `${d.cal}-${slot}`, vuRev),
				"text/calendar",
				"edit",
				etag ? { "If-Match": etag } : {},
			);
		},
	},
	delete: {
		pool: true,
		setup: (c, h) => {
			const cal = workCollection(c, h.calHome, "calendar");
			fill(c, cal, POOL, "calendar", "p");
			return { cal };
		},
		iter: (c, d) =>
			c.req(
				"DELETE",
				`${d.cal}p-${exec.scenario.iterationInTest}.ics`,
				null,
				{},
				"delete",
				[200, 204],
			),
	},
	move: {
		pool: true,
		setup: (c, h) => {
			const from = workCollection(c, h.calHome, "calendar");
			const to = `${h.calHome}w-move-dest-${Date.now()}/`;
			c.freshCollection(to, "calendar", "Move destination");
			fill(c, from, POOL, "calendar", "p");
			return { cal: from, extra: [to], to };
		},
		iter: (c, d) => {
			const n = exec.scenario.iterationInTest;
			c.req(
				"MOVE",
				`${d.cal}p-${n}.ics`,
				null,
				{ Destination: `${d.to}p-${n}.ics`, Overwrite: "F" },
				"move",
				[201, 204],
			);
		},
	},
	recur_override: {
		setup: (c, h) => {
			const cal = workCollection(c, h.calHome, "calendar");
			for (let v = 0; v < VUS; v++) {
				c.put(
					`${cal}series-${v + 1}.ics`,
					recurringWithOverride(v, `series-${v + 1}`, 1),
					"text/calendar",
				);
			}
			return { cal };
		},
		iter: (c, d) => {
			const v = exec.vu.idInTest;
			vuRev++;
			c.put(
				`${d.cal}series-${v}.ics`,
				recurringWithOverride(v - 1, `series-${v}`, 1 + (vuRev % 50)),
				"text/calendar",
				"recur_override",
			);
		},
	},

	// --- CalDAV reads against seed-cal-<SIZE> ---
	get: {
		iter: (c, d) => {
			const i = rand(SIZE);
			c.req("GET", `${seedCal(d.h)}ev-${i}.ics`, null, {}, "get", [200], (r) =>
				new RegExp(`UID:seed-ev-${i}\\r?\\n`).test(r.body),
			);
		},
	},
	propfind_d1: {
		iter: (c, d) =>
			c.propfind(
				seedCal(d.h),
				"<d:getetag/><d:getcontenttype/>",
				1,
				"propfind_d1",
				(r) => members(r, ".ics").length === SIZE,
			),
	},
	query_range: {
		iter: (c, d) => {
			const [s, e, want] = monthWindow();
			c.report(
				seedCal(d.h),
				calQuery("<c:calendar-data/>").replace("%S%", s).replace("%E%", e),
				1,
				"query_range",
				(r) => members(r, ".ics").length === want,
			);
		},
	},
	query_expand: {
		iter: (c, d) => {
			const [s, e, want] = monthWindow();
			c.report(
				seedCal(d.h),
				calQuery(
					`<c:calendar-data><c:expand start="${s}" end="${e}"/></c:calendar-data>`,
				)
					.replace("%S%", s)
					.replace("%E%", e),
				1,
				"query_expand",
				(r) =>
					members(r, ".ics").length === want &&
					!r.body.includes("RRULE") &&
					r.body.includes("RECURRENCE-ID"),
			);
		},
	},
	multiget: {
		iter: (c, d) => {
			const hrefs = distinctHrefs(`${path(seedCal(d.h))}ev-`, ".ics", 50);
			c.report(
				seedCal(d.h),
				"<c:calendar-multiget %NS%><d:prop><d:getetag/><c:calendar-data/></d:prop>" +
					`${hrefs.map((h) => `<d:href>${h}</d:href>`).join("")}</c:calendar-multiget>`,
				1,
				"multiget",
				(r) => withData(r, "BEGIN:VCALENDAR") === hrefs.length,
			);
		},
	},
	sync_initial: {
		iter: (c, d) =>
			c.report(
				seedCal(d.h),
				syncBody(null),
				0,
				"sync_initial",
				(r) => members(r, ".ics").length === SIZE && syncToken(r.body) !== null,
			),
	},
	sync_incr: {
		setup: (c, h) => {
			const cal = workCollection(c, h.calHome, "calendar");
			fill(c, cal, VUS * PER_VU, "calendar", "s");
			return { cal };
		},
		iter: (c, d) => {
			if (vuToken === null)
				vuToken = syncToken(c.report(d.cal, syncBody(null), 0).body);
			const slot = vuSlot();
			vuRev++;
			c.put(
				`${d.cal}s-${slot}.ics`,
				event(slot, `${d.cal}-${slot}`, vuRev),
				"text/calendar",
			);
			const res = c.report(d.cal, syncBody(vuToken), 0, "sync_incr");
			vuToken = syncToken(res.body) || vuToken;
		},
	},

	// --- CardDAV ---
	card_create: {
		setup: (c, h) => ({ book: workCollection(c, h.cardHome, "addressbook") }),
		iter: (c, d) =>
			c.put(
				`${d.book}${uniq()}.vcf`,
				vcard(rand(100_000), `card-${uniq()}`),
				"text/vcard",
				"card_create",
			),
	},
	card_edit: {
		setup: (c, h) => {
			const book = workCollection(c, h.cardHome, "addressbook");
			fill(c, book, VUS * PER_VU, "addressbook", "e");
			return { book };
		},
		iter: (c, d) => {
			const slot = vuSlot();
			const url = `${d.book}e-${slot}.vcf`;
			const etag = c.req("GET", url).headers.Etag;
			vuRev++;
			c.put(
				url,
				vcard(slot, `${d.book}-${slot}`, vuRev),
				"text/vcard",
				"card_edit",
				etag ? { "If-Match": etag } : {},
			);
		},
	},
	card_delete: {
		pool: true,
		setup: (c, h) => {
			const book = workCollection(c, h.cardHome, "addressbook");
			fill(c, book, POOL, "addressbook", "p");
			return { book };
		},
		iter: (c, d) =>
			c.req(
				"DELETE",
				`${d.book}p-${exec.scenario.iterationInTest}.vcf`,
				null,
				{},
				"card_delete",
				[200, 204],
			),
	},
	card_get: {
		iter: (c, d) => {
			const i = rand(SIZE);
			c.req(
				"GET",
				`${seedBook(d.h)}vc-${i}.vcf`,
				null,
				{},
				"card_get",
				[200],
				(r) => new RegExp(`UID:seed-vc-${i}\\r?\\n`).test(r.body),
			);
		},
	},
	card_query: {
		iter: (c, d) => {
			const n = rand(SIZE);
			c.report(
				seedBook(d.h),
				"<card:addressbook-query %NS%><d:prop><d:getetag/><card:address-data/></d:prop>" +
					`<card:filter><card:prop-filter name="FN"><card:text-match collation="i;unicode-casemap" match-type="contains">` +
					`Contact ${n}</card:text-match></card:prop-filter></card:filter></card:addressbook-query>`,
				1,
				"card_query",
				(r) => members(r, ".vcf").length === cardMatchCount(SIZE, n),
			);
		},
	},
	card_multiget: {
		iter: (c, d) => {
			const hrefs = distinctHrefs(`${path(seedBook(d.h))}vc-`, ".vcf", 50);
			c.report(
				seedBook(d.h),
				"<card:addressbook-multiget %NS%><d:prop><d:getetag/><card:address-data/></d:prop>" +
					`${hrefs.map((h) => `<d:href>${h}</d:href>`).join("")}</card:addressbook-multiget>`,
				1,
				"card_multiget",
				(r) => withData(r, "BEGIN:VCARD") === hrefs.length,
			);
		},
	},
	card_sync_initial: {
		iter: (c, d) =>
			c.report(
				seedBook(d.h),
				syncBody(null),
				0,
				"card_sync_initial",
				(r) => members(r, ".vcf").length === SIZE && syncToken(r.body) !== null,
			),
	},
};

const sc = SCENARIOS[SCENARIO];
if (!sc) throw new Error(`unknown SCENARIO ${SCENARIO}`);

// Pool scenarios consume a fixed set of objects, so they get no warm-up
export const options = {
	scenarios: sc.pool
		? {
				[SCENARIO]: {
					executor: "shared-iterations",
					vus: VUS,
					iterations: POOL,
					maxDuration: "10m",
				},
			}
		: {
				warmup: { executor: "constant-vus", vus: VUS, duration: WARMUP },
				[SCENARIO]: {
					executor: "constant-vus",
					vus: VUS,
					duration: DURATION,
					startTime: WARMUP,
				},
			},
	setupTimeout: "5m",
	summaryTrendStats: [
		"avg",
		"min",
		"med",
		"p(90)",
		"p(95)",
		"p(99)",
		"max",
		"count",
	],
};

export function setup() {
	const c = new Client(srv, "alice");
	const h = c.discover();
	const d = { h, ...(sc.setup ? sc.setup(c, h) : {}) };
	return { ...d, started: Date.now() };
}

export default function (d) {
	sc.iter(new Client(srv, "alice"), d);
}

export function teardown(d) {
	const c = new Client(srv, "alice");
	for (const url of [d.cal, d.book, ...(d.extra || [])].filter(Boolean))
		c.req("DELETE", url);
}

export function handleSummary(data) {
	const m = data.metrics;
	const trend = m[`op_${SCENARIO}`];
	const failed = m[`op_${SCENARIO}_failed`];
	// excludes setup (whose fills would dilute pool scenarios) and warm-up
	const elapsed = sc.pool
		? (Date.now() - data.setup_data.started) / 1000
		: seconds(DURATION);
	const result = {
		server: SERVER,
		scenario: SCENARIO,
		size: SIZE,
		vus: VUS,
		duration_s: elapsed,
		ok: trend ? trend.values.count : 0,
		failed_rate: failed ? failed.values.rate : null,
		rps: trend ? trend.values.count / elapsed : 0,
		latency_ms: trend ? trend.values : null,
		checks: m.checks ? m.checks.values : null,
	};
	const line =
		`[${SERVER}] ${SCENARIO} size=${SIZE} vus=${VUS}: ok=${result.ok} ` +
		`failed=${((result.failed_rate || 0) * 100).toFixed(1)}% ` +
		(trend
			? `med=${trend.values.med.toFixed(1)}ms p95=${trend.values["p(95)"].toFixed(1)}ms rps=${result.rps.toFixed(1)}`
			: "no samples") +
		"\n";
	const out = { stdout: line };
	if (__ENV.OUT) out[__ENV.OUT] = JSON.stringify(result, null, 2);
	return out;
}
