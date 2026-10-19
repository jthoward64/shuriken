// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Layer } from "effect";
import { AppConfigService } from "#src/config.ts";
import { FileService } from "#src/platform/file.ts";
import { testAppConfig } from "#src/testing/config.ts";
import { staticHandler } from "./static.ts";

const QUOTED_ETAG = /^"[0-9a-f]{16}"$/u;

const configLayer = Layer.succeed(AppConfigService, testAppConfig);

const noFilesLayer = Layer.succeed(FileService, {
	readText: () => Effect.die("stub"),
	readBytes: () => Effect.die("stub"),
	exists: () => Effect.succeed(false),
	mimeType: () => undefined,
	glob: () => Effect.succeed([]),
});

const CONTENT = new TextEncoder().encode("console.log('hi')");

const oneFileLayer = Layer.succeed(FileService, {
	readText: () => Effect.die("stub"),
	readBytes: () => Effect.succeed(CONTENT),
	exists: () => Effect.succeed(true),
	mimeType: () => "text/javascript; charset=utf-8",
	glob: () => Effect.succeed([]),
});

const run = (
	path: string,
	layer: typeof noFilesLayer = noFilesLayer,
	headers?: HeadersInit,
): Promise<Response> =>
	Effect.provide(
		staticHandler(new Request(`http://localhost${path}`, { headers })),
		Layer.mergeAll(layer, configLayer),
	).pipe(Effect.runPromise);

describe("staticHandler", () => {
	it("returns 404 when file does not exist", async () => {
		const res = await run("/static/app.js");
		expect(res.status).toBe(404);
	});

	it("rejects a literal .. segment even with a would-be file match", async () => {
		const res = await run("/static/../../etc/passwd", oneFileLayer);
		expect(res.status).toBe(404);
	});

	it("returns 404 for any path when no files exist", async () => {
		const res = await run("/static/styles.css");
		expect(res.status).toBe(404);
	});

	it("sets a strong ETag and Cache-Control on a served file", async () => {
		const res = await run("/static/vendor/htmx.min.js", oneFileLayer);
		expect(res.status).toBe(200);
		expect(res.headers.get("ETag")).toMatch(QUOTED_ETAG);
		expect(res.headers.get("Cache-Control")).toBe(
			"public, max-age=300, must-revalidate",
		);
	});

	it("returns 304 when If-None-Match matches the computed ETag", async () => {
		const first = await run("/static/vendor/htmx.min.js", oneFileLayer);
		const etag = first.headers.get("ETag");
		expect(etag).not.toBeNull();

		const second = await run("/static/vendor/htmx.min.js", oneFileLayer, {
			"If-None-Match": etag ?? "",
		});
		expect(second.status).toBe(304);
		expect(second.headers.get("ETag")).toBe(etag);
	});
});
