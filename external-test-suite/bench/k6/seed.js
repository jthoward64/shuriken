// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Fills seed-cal-<SIZE> and seed-card-<SIZE> with SIZE events and SIZE cards.
// Env: SERVER, SIZE

import { check } from "k6";
import exec from "k6/execution";
import { event, vcard } from "./lib/data.js";
import { Client } from "./lib/dav.js";
import { server } from "./lib/servers.js";

const SIZE = Number(__ENV.SIZE);
const srv = server(__ENV.SERVER);

export const options = {
	scenarios: {
		seed: {
			executor: "shared-iterations",
			vus: 8,
			iterations: SIZE,
			maxDuration: "30m",
		},
	},
	setupTimeout: "2m",
	thresholds: { checks: ["rate==1"] },
	summaryTrendStats: ["avg", "med", "p(95)", "max"],
};

export function setup() {
	const c = new Client(srv, "alice");
	const homes = c.discover();
	const cal = `${homes.calHome}seed-cal-${SIZE}/`;
	const book = `${homes.cardHome}seed-card-${SIZE}/`;
	c.freshCollection(cal, "calendar", `Seed ${SIZE}`);
	c.freshCollection(book, "addressbook", `Seed ${SIZE}`);
	return { cal, book };
}

export default function ({ cal, book }) {
	const c = new Client(srv, "alice");
	const i = exec.scenario.iterationInTest;
	const ev = c.put(
		`${cal}ev-${i}.ics`,
		event(i, `seed-ev-${i}`),
		"text/calendar",
	);
	const vc = c.put(
		`${book}vc-${i}.vcf`,
		vcard(i, `seed-vc-${i}`),
		"text/vcard",
	);
	check(ev, {
		"seed event stored": (r) => r.status === 201 || r.status === 204,
	});
	check(vc, {
		"seed card stored": (r) => r.status === 201 || r.status === 204,
	});
}
