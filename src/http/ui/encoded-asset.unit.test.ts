// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Option } from "effect";
import { describe, expect, it } from "vitest";
import {
	type ContentCoding,
	type EncodedAsset,
	encodedAssetResponse,
	negotiateCoding,
} from "./encoded-asset.ts";

const ALL: ReadonlySet<ContentCoding> = new Set(["br", "zstd", "gzip"]);

const bytes = (text: string) => new TextEncoder().encode(text);

const asset: EncodedAsset = {
	identity: { body: bytes("plain"), etag: '"abc"' },
	encoded: new Map<ContentCoding, EncodedAsset["identity"]>([
		["br", { body: bytes("br-bytes"), etag: '"abc-br"' }],
		["gzip", { body: bytes("gz-bytes"), etag: '"abc-gzip"' }],
	]),
};

const get = (headers: Record<string, string>) =>
	new Request("http://localhost/static/app.css", { headers });

describe("negotiateCoding", () => {
	it("prefers brotli when a browser accepts every coding equally", () => {
		expect(negotiateCoding("gzip, deflate, br, zstd", ALL)).toEqual(
			Option.some("br"),
		);
	});

	it("follows the client's weights over the server's order", () => {
		expect(negotiateCoding("br;q=0.5, zstd;q=0.9, gzip", ALL)).toEqual(
			Option.some("gzip"),
		);
		expect(negotiateCoding("br;q=0.5, zstd;q=0.9", ALL)).toEqual(
			Option.some("zstd"),
		);
	});

	it("offers only what was precompressed", () => {
		expect(negotiateCoding("zstd, gzip", new Set(["gzip"]))).toEqual(
			Option.some("gzip"),
		);
	});

	it("serves identity when nothing acceptable is available", () => {
		expect(negotiateCoding(null, ALL)).toEqual(Option.none());
		expect(negotiateCoding("", ALL)).toEqual(Option.none());
		expect(negotiateCoding("deflate", ALL)).toEqual(Option.none());
		expect(negotiateCoding("br;q=0, gzip;q=0", ALL)).toEqual(Option.none());
	});

	it("applies the wildcard to codings not listed", () => {
		expect(negotiateCoding("*", ALL)).toEqual(Option.some("br"));
		expect(negotiateCoding("br;q=0, *;q=0.5", ALL)).toEqual(
			Option.some("zstd"),
		);
	});

	it("keeps identity when the client ranks it above every coding", () => {
		expect(negotiateCoding("identity, br;q=0.5", ALL)).toEqual(Option.none());
	});

	it("matches coding names case-insensitively", () => {
		expect(negotiateCoding("GZIP", new Set(["gzip"]))).toEqual(
			Option.some("gzip"),
		);
	});
});

describe("encodedAssetResponse", () => {
	it("serves the negotiated variant under its own ETag", async () => {
		const res = encodedAssetResponse(
			get({ "accept-encoding": "br, gzip" }),
			asset,
			"text/css",
		);
		expect(res.headers.get("content-encoding")).toBe("br");
		expect(res.headers.get("etag")).toBe('"abc-br"');
		expect(res.headers.get("vary")).toBe("Accept-Encoding");
		expect(await res.text()).toBe("br-bytes");
	});

	it("serves identity without a Content-Encoding", async () => {
		const res = encodedAssetResponse(get({}), asset, "text/css");
		expect(res.headers.get("content-encoding")).toBeNull();
		expect(res.headers.get("etag")).toBe('"abc"');
		expect(await res.text()).toBe("plain");
	});

	it("answers 304 only for the representation the client holds", () => {
		expect(
			encodedAssetResponse(
				get({ "accept-encoding": "br", "if-none-match": '"abc-br"' }),
				asset,
				"text/css",
			).status,
		).toBe(304);
		expect(
			encodedAssetResponse(
				get({ "accept-encoding": "br", "if-none-match": '"abc"' }),
				asset,
				"text/css",
			).status,
		).toBe(200);
	});

	it("omits Vary when there is nothing to negotiate", () => {
		const res = encodedAssetResponse(
			get({ "accept-encoding": "br" }),
			{ identity: asset.identity, encoded: new Map() },
			"text/css",
		);
		expect(res.headers.get("vary")).toBeNull();
	});
});
