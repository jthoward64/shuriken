// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import { InternalError } from "#src/domain/errors.ts";
import { HTTP_NOT_MODIFIED, HTTP_OK } from "#src/http/status.ts";
import { FileService } from "#src/platform/file.ts";
import { strongEtag } from "./asset-etag.ts";

/** Content codings precompressed at build time, most preferred first when a client weighs them equally */
export const CODINGS = ["br", "zstd", "gzip"] as const;
export type ContentCoding = (typeof CODINGS)[number];

/** Suffix of the file holding an asset's precompressed variant (scripts/compress-assets.ts) */
export const CODING_EXTENSIONS: Readonly<Record<ContentCoding, string>> = {
	br: ".br",
	zstd: ".zst",
	gzip: ".gz",
};

interface Representation {
	readonly body: Uint8Array<ArrayBuffer>;
	readonly etag: string;
}

/** One asset's bytes, plus whichever precompressed variants the build produced */
export interface EncodedAsset {
	readonly identity: Representation;
	readonly encoded: ReadonlyMap<ContentCoding, Representation>;
}

const CACHE_CONTROL = "public, max-age=300, must-revalidate";
const ACCEPT_SEPARATOR = /\s*,\s*/u;
const PARAM_SEPARATOR = /\s*;\s*/u;
const Q_PARAM = /^q=([0-9.]+)$/iu;

// A variant's ETag must differ from the identity's (RFC 9110 section 8.8.3)
const variantEtag = (etag: string, coding: ContentCoding): string =>
	`${etag.slice(0, -1)}-${coding}"`;

/** Reads `path` and any precompressed siblings; `missing` explains an absent `path` */
export const loadEncodedAsset = (
	path: string,
	missing: string,
): Effect.Effect<EncodedAsset, InternalError, FileService> =>
	Effect.gen(function* () {
		const files = yield* FileService;
		const body = yield* files
			.readBytes(path)
			.pipe(
				Effect.mapError(
					(cause) =>
						new InternalError({ cause: new Error(missing, { cause }) }),
				),
			);
		const etag = yield* strongEtag(body);
		const encoded = new Map<ContentCoding, Representation>();
		for (const coding of CODINGS) {
			const variantPath = `${path}${CODING_EXTENSIONS[coding]}`;
			if (yield* files.exists(variantPath)) {
				encoded.set(coding, {
					body: (yield* files.readBytes(variantPath)).slice(),
					etag: variantEtag(etag, coding),
				});
			}
		}
		return { identity: { body: body.slice(), etag }, encoded };
	});

/** Each listed coding's weight; `*` stands for every coding not listed (RFC 9110 section 12.5.3) */
const parseAcceptEncoding = (header: string): ReadonlyMap<string, number> =>
	new Map(
		header
			.split(ACCEPT_SEPARATOR)
			.filter((entry) => entry !== "")
			.map((entry) => {
				const [coding = "", ...params] = entry.split(PARAM_SEPARATOR);
				const weight = Option.firstSomeOf(
					params.map((param) =>
						Option.fromNullishOr(Q_PARAM.exec(param)?.[1]).pipe(
							Option.map(Number),
						),
					),
				).pipe(Option.getOrElse(() => 1));
				return [coding.toLowerCase(), weight] as const;
			}),
	);

/** The best precompressed coding `accept` allows, or none when identity is preferred or nothing matches */
export const negotiateCoding = (
	accept: string | null,
	available: ReadonlySet<ContentCoding>,
): Option.Option<ContentCoding> => {
	const weights = parseAcceptEncoding(accept ?? "");
	const weightOf = (coding: string): number =>
		weights.get(coding) ?? weights.get("*") ?? 0;
	const best = CODINGS.filter((coding) => available.has(coding)).reduce<
		Option.Option<ContentCoding>
	>(
		(chosen, coding) =>
			weightOf(coding) > 0 &&
			Option.match(chosen, {
				onNone: () => true,
				onSome: (current) => weightOf(coding) > weightOf(current),
			})
				? Option.some(coding)
				: chosen,
		Option.none(),
	);
	// Identity is acceptable unless excluded, so it wins only when explicitly ranked above the coding
	return Option.filter(
		best,
		(coding) => (weights.get("identity") ?? 0) <= weightOf(coding),
	);
};

/** 200 with the negotiated representation, or 304 when the client already holds it */
export const encodedAssetResponse = (
	req: Request,
	asset: EncodedAsset,
	contentType: string,
): Response => {
	const coding = negotiateCoding(
		req.headers.get("accept-encoding"),
		new Set(asset.encoded.keys()),
	);
	const representation = Option.match(coding, {
		onNone: () => asset.identity,
		onSome: (c) => asset.encoded.get(c) ?? asset.identity,
	});
	const headers: Record<string, string> = {
		ETag: representation.etag,
		"Cache-Control": CACHE_CONTROL,
		...(asset.encoded.size > 0 ? { Vary: "Accept-Encoding" } : {}),
	};
	if (req.headers.get("if-none-match") === representation.etag) {
		return new Response(null, { status: HTTP_NOT_MODIFIED, headers });
	}
	return new Response(representation.body, {
		status: HTTP_OK,
		headers: {
			...headers,
			"Content-Type": contentType,
			...Option.match(coding, {
				onNone: () => ({}),
				onSome: (c) => ({ "Content-Encoding": c }),
			}),
		},
	});
};
