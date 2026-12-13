// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { PgTypes } from "@effect/sql-pg";
import { Effect, Result } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import {
	COMPOSITE_TYPE,
	type DatetimeRecord,
} from "./drizzle/schema/datetime-list-codec.ts";

const INTERVAL_OID = 1186;
const NULL_LENGTH = -1;
const INT32_BYTES = 4;
// A record field's header: its type OID, then its length
const FIELD_HEADER_BYTES = 2 * INT32_BYTES;
// Binary interval layout: int64 microseconds, int32 days, int32 months
const INTERVAL_DAYS_OFFSET = 8;
const INTERVAL_MONTHS_OFFSET = 12;
const MICROSECOND_DIGITS = 6;
const TRAILING_ZEROS = /0+$/u;
// Microseconds from the Unix epoch to the Postgres epoch, 2000-01-01T00:00:00Z
const PG_EPOCH_MICROS = 946_684_800_000_000n;
const NANOS_PER_MICRO = 1000n;
const MICROS_PER_SECOND = 1_000_000n;
const SECONDS_PER_MINUTE = 60n;
const SECONDS_PER_HOUR = 3600n;
const MONTHS_PER_YEAR = 12;

const utf8 = new TextDecoder();

const codecFailure = (message: string) =>
	Result.fail(new PgTypes.CodecError({ message }));

const decodeOnly = <A>(
	name: string,
	decode: (bytes: Uint8Array) => A,
): PgTypes.Codec<A> => ({
	encode: () => codecFailure(`${name} binds as text, not binary`),
	decode: (bytes) =>
		Result.try({
			try: () => decode(bytes),
			catch: (e) =>
				new PgTypes.CodecError({ message: `${name}: ${String(e)}` }),
		}),
});

const view = (bytes: Uint8Array): DataView =>
	new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** A binary `timestamp` as the ISO text of its wall time */
const timestampWall = (bytes: Uint8Array): string =>
	Temporal.Instant.fromEpochNanoseconds(
		(view(bytes).getBigInt64(0) + PG_EPOCH_MICROS) * NANOS_PER_MICRO,
	)
		.toZonedDateTimeISO("UTC")
		.toPlainDateTime()
		.toString();

/** The fields of a binary composite record, NULL fields as undefined */
const recordFields = (bytes: Uint8Array): Array<Uint8Array | undefined> => {
	const data = view(bytes);
	const count = data.getInt32(0);
	const fields: Array<Uint8Array | undefined> = [];
	let offset = INT32_BYTES;
	for (let i = 0; i < count; i++) {
		const length = data.getInt32(offset + INT32_BYTES);
		offset += FIELD_HEADER_BYTES;
		if (length === NULL_LENGTH) {
			fields.push(undefined);
		} else {
			fields.push(bytes.subarray(offset, offset + length));
			offset += length;
		}
	}
	return fields;
};

const datetimeRecordCodec = decodeOnly(
	COMPOSITE_TYPE,
	(bytes): DatetimeRecord => {
		const [wall, zone] = recordFields(bytes);
		if (wall === undefined) {
			throw new Error("NULL wall time");
		}
		return {
			wall: timestampWall(wall),
			zone: zone === undefined ? null : utf8.decode(zone),
		};
	},
);

const MICROS_PER_MINUTE = SECONDS_PER_MINUTE * MICROS_PER_SECOND;

/** Signed seconds of a sub-minute microsecond count, fraction trimmed */
const secondsText = (micros: bigint): string => {
	const magnitude = micros < 0n ? -micros : micros;
	const fraction = magnitude % MICROS_PER_SECOND;
	const fractionText =
		fraction === 0n
			? ""
			: `.${String(fraction).padStart(MICROSECOND_DIGITS, "0").replace(TRAILING_ZEROS, "")}`;
	return `${micros < 0n ? "-" : ""}${magnitude / MICROS_PER_SECOND}${fractionText}`;
};

const unitText = (parts: ReadonlyArray<readonly [number | bigint, string]>) =>
	parts
		.filter(([n]) => n !== 0 && n !== 0n)
		.map(([n, unit]) => `${n}${unit}`)
		.join("");

/** ISO 8601 duration text of a binary `interval`, each component keeping its own sign as Postgres' iso_8601 style does */
const intervalIso = (bytes: Uint8Array): string => {
	const data = view(bytes);
	const micros = data.getBigInt64(0);
	const days = data.getInt32(INTERVAL_DAYS_OFFSET);
	const months = data.getInt32(INTERVAL_MONTHS_OFFSET);
	const totalSeconds = micros / MICROS_PER_SECOND;
	const subMinute = micros % MICROS_PER_MINUTE;
	const date = unitText([
		[Math.trunc(months / MONTHS_PER_YEAR), "Y"],
		[months % MONTHS_PER_YEAR, "M"],
		[days, "D"],
	]);
	const time = `${unitText([
		[totalSeconds / SECONDS_PER_HOUR, "H"],
		[(totalSeconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE, "M"],
	])}${subMinute === 0n ? "" : `${secondsText(subMinute)}S`}`;
	if (date === "" && time === "") {
		return "PT0S";
	}
	return `P${date}${time === "" ? "" : `T${time}`}`;
};

const intervalCodec = decodeOnly("interval", intervalIso);

/** Codecs for the types the built-in binary catalogue lacks or decodes to a shape the schema does not read */
export const makeTypeRegistry = (): PgTypes.Registry => {
	const registry = PgTypes.makeRegistry();
	registry.register(INTERVAL_OID, intervalCodec);
	return registry;
};

/** Registers the `dav_datetime` codec, and its array, at the OIDs this database gave the type */
export const registerDatetimeRecord = (
	registry: PgTypes.Registry,
	oid: number,
	arrayOid: number,
): void => registry.register(oid, datetimeRecordCodec, { arrayOid });

/** Registers the codecs for this database's own types, whose OIDs only it knows; also proves the connection */
export const registerDatabaseTypes = (
	client: SqlClient,
	registry: PgTypes.Registry,
): Effect.Effect<void, SqlError | PgTypes.CodecError> =>
	client<{
		readonly oid: number;
		readonly arrayOid: number;
	}>`SELECT oid::int AS "oid", typarray::int AS "arrayOid" FROM pg_type WHERE typname = ${COMPOSITE_TYPE}`.pipe(
		Effect.flatMap(([row]) =>
			row === undefined
				? Effect.fail(
						new PgTypes.CodecError({
							message: `type ${COMPOSITE_TYPE} is missing; run the migrations`,
						}),
					)
				: Effect.sync(() =>
						registerDatetimeRecord(registry, row.oid, row.arrayOid),
					),
		),
	);
