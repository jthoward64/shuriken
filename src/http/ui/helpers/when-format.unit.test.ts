// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Option } from "effect";
import { Temporal } from "temporal-polyfill";
import type { EventTime } from "#src/data/icalendar/occurrences.ts";
import { formatRange, recurrenceLabel } from "./when-format.ts";

const floating = (iso: string): EventTime => ({
	kind: "floating",
	value: Temporal.PlainDateTime.from(iso),
});
const date = (iso: string): EventTime => ({
	kind: "date",
	value: Temporal.PlainDate.from(iso),
});

describe("formatRange", () => {
	it("shows only the end clock on the same day", () => {
		expect(
			formatRange(
				floating("2026-06-01T09:00"),
				Option.some(floating("2026-06-01T09:30")),
			),
		).toBe("Mon, Jun 1, 2026 · 9:00 AM – 9:30 AM");
	});

	it("shows the full end when it is on another day", () => {
		expect(
			formatRange(
				floating("2026-06-01T20:00"),
				Option.some(floating("2026-06-02T08:00")),
			),
		).toBe("Mon, Jun 1, 2026 · 8:00 PM – Tue, Jun 2, 2026 · 8:00 AM");
	});

	it("shows one date for a one-day all-day event and the last day of a longer one", () => {
		expect(
			formatRange(date("2026-06-01"), Option.some(date("2026-06-02"))),
		).toBe("Mon, Jun 1, 2026");
		expect(
			formatRange(date("2026-06-01"), Option.some(date("2026-06-04"))),
		).toBe("Mon, Jun 1, 2026 – Wed, Jun 3, 2026");
	});

	it("names the zone of a zoned range once", () => {
		const z = (iso: string): EventTime => ({
			kind: "zoned",
			value: Temporal.ZonedDateTime.from(iso),
		});
		expect(
			formatRange(
				z("2026-06-01T09:00:00+02:00[Europe/Berlin]"),
				Option.some(z("2026-06-01T10:00:00+02:00[Europe/Berlin]")),
			),
		).toBe("Mon, Jun 1, 2026 · 9:00 AM – 10:00 AM (Europe/Berlin)");
	});
});

describe("recurrenceLabel", () => {
	it("describes cadence, weekdays and end", () => {
		expect(recurrenceLabel("FREQ=DAILY")).toBe("Repeats daily");
		expect(recurrenceLabel("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE")).toBe(
			"Every 2 weeks on Mon, Wed",
		);
		expect(recurrenceLabel("FREQ=WEEKLY;COUNT=10")).toBe(
			"Repeats weekly, 10 times",
		);
		expect(recurrenceLabel("FREQ=MONTHLY;UNTIL=20261231T090000Z")).toBe(
			"Repeats monthly, until Dec 31, 2026",
		);
	});

	it("leaves ordinal weekdays to the cadence alone", () => {
		expect(recurrenceLabel("FREQ=MONTHLY;BYDAY=1MO")).toBe("Repeats monthly");
	});
});
