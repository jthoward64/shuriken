// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { eventWhenFromInputs, eventWhenInputs } from "./when-inputs.ts";

describe("eventWhenInputs", () => {
	it("shows an all-day event's last day, not its exclusive end", () => {
		expect(
			eventWhenInputs({ allDay: true, start: "2026-06-01", end: "2026-06-04" }),
		).toEqual({
			start: "2026-06-01T09:00",
			end: "2026-06-01T10:00",
			startDate: "2026-06-01",
			endDate: "2026-06-03",
		});
	});

	it("shows a one-day event as a single day whether or not it has an end", () => {
		const blank = eventWhenInputs({
			allDay: true,
			start: "2026-06-01",
			end: "",
		});
		const explicit = eventWhenInputs({
			allDay: true,
			start: "2026-06-01",
			end: "2026-06-02",
		});
		expect(blank.endDate).toBe("2026-06-01");
		expect(explicit.endDate).toBe("2026-06-01");
	});

	it("carries a timed event's dates into the all-day set", () => {
		expect(
			eventWhenInputs({
				allDay: false,
				start: "2026-06-01T20:00",
				end: "2026-06-02T08:00",
			}),
		).toEqual({
			start: "2026-06-01T20:00",
			end: "2026-06-02T08:00",
			startDate: "2026-06-01",
			endDate: "2026-06-02",
		});
	});
});

describe("eventWhenFromInputs", () => {
	const inputs = {
		start: "2026-06-01T09:00",
		end: "2026-06-01T10:00",
		startDate: "2026-06-01",
		endDate: "2026-06-03",
	};

	it("reads the set the all-day box selects", () => {
		expect(eventWhenFromInputs(false, inputs)).toEqual({
			start: "2026-06-01T09:00",
			end: "2026-06-01T10:00",
		});
		expect(eventWhenFromInputs(true, inputs)).toEqual({
			start: "2026-06-01",
			end: "2026-06-04",
		});
	});

	it("leaves a one-day all-day end blank", () => {
		expect(
			eventWhenFromInputs(true, { ...inputs, endDate: "2026-06-01" }),
		).toEqual({ start: "2026-06-01", end: "" });
	});
});
