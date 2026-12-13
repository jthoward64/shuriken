// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { PgTypes } from "@effect/sql-pg";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Result } from "effect";
import { makeTypeRegistry, registerDatetimeRecord } from "./pg-types.ts";

const BINARY = 1;
const INTERVAL_OID = 1186;
const TIMESTAMP_OID = 1114;
const TEXT_OID = 25;
const RECORD_OID = 90_001;
const RECORD_ARRAY_OID = 90_002;
const PG_EPOCH_MICROS = 946_684_800_000_000n;

const int32 = (n: number): Array<number> => {
	const b = new DataView(new ArrayBuffer(4));
	b.setInt32(0, n);
	return [...new Uint8Array(b.buffer)];
};
const int64 = (n: bigint): Array<number> => {
	const b = new DataView(new ArrayBuffer(8));
	b.setBigInt64(0, n);
	return [...new Uint8Array(b.buffer)];
};
const field = (oid: number, bytes: Array<number> | undefined) =>
	bytes === undefined
		? [...int32(oid), ...int32(-1)]
		: [...int32(oid), ...int32(bytes.length), ...bytes];

const timestamp = (iso: string): Array<number> =>
	int64(
		Temporal.PlainDateTime.from(iso).toZonedDateTime("UTC").epochNanoseconds /
			1000n -
			PG_EPOCH_MICROS,
	);

const record = (wall: string, zone: string | undefined): Array<number> => [
	...int32(2),
	...field(TIMESTAMP_OID, timestamp(wall)),
	...field(
		TEXT_OID,
		zone === undefined ? undefined : [...new TextEncoder().encode(zone)],
	),
];

const interval = (micros: bigint, days: number, months: number) =>
	new Uint8Array([...int64(micros), ...int32(days), ...int32(months)]);

const registry = makeTypeRegistry();
registerDatetimeRecord(registry, RECORD_OID, RECORD_ARRAY_OID);

const decode = (bytes: Uint8Array, oid: number): unknown =>
	Result.getOrThrow(PgTypes.decode(bytes, oid, BINARY, registry));

describe("pg-types", () => {
	it("decodes a dav_datetime record to its ISO wall time and zone", () => {
		expect(
			decode(
				new Uint8Array(record("2026-12-19T09:00:00.123456", "Europe/Berlin")),
				RECORD_OID,
			),
		).toEqual({ wall: "2026-12-19T09:00:00.123456", zone: "Europe/Berlin" });
	});

	it("decodes a NULL zone as floating", () => {
		expect(
			decode(
				new Uint8Array(record("1999-01-01T00:00:00", undefined)),
				RECORD_OID,
			),
		).toEqual({ wall: "1999-01-01T00:00:00", zone: null });
	});

	it("decodes a dav_datetime array element by element", () => {
		const elements = [
			record("2026-12-18T09:00:00", "UTC"),
			record("2026-12-19T09:00:00", undefined),
		];
		const array = new Uint8Array([
			...int32(1),
			...int32(0),
			...int32(RECORD_OID),
			...int32(elements.length),
			...int32(1),
			...elements.flatMap((e) => [...int32(e.length), ...e]),
		]);
		expect(decode(array, RECORD_ARRAY_OID)).toEqual([
			{ wall: "2026-12-18T09:00:00", zone: "UTC" },
			{ wall: "2026-12-19T09:00:00", zone: null },
		]);
	});

	it("decodes an interval to Postgres' iso_8601 text", () => {
		const cases: Array<[Uint8Array, string]> = [
			[interval(0n, 0, 0), "PT0S"],
			[interval(3_600_000_000n, 0, 0), "PT1H"],
			[interval(-3_600_000_000n, 0, 0), "PT-1H"],
			[interval(7_200_000_000n, 1, 0), "P1DT2H"],
			[interval(14_706_000_000n, 3, 14), "P1Y2M3DT4H5M6S"],
			[interval(0n, -3, -10), "P-10M-3D"],
			[interval(-60_500_000n, 0, 0), "PT-1M-0.5S"],
			[interval(1n, 0, 0), "PT0.000001S"],
			[interval(3_600_000_100n, 0, 0), "PT1H0.0001S"],
		];
		for (const [bytes, text] of cases) {
			expect(decode(bytes, INTERVAL_OID)).toBe(text);
		}
	});
});
