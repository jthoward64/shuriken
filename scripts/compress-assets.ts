// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Build step: writes a precompressed copy of each compiled UI asset beside it,
// one per content coding the server negotiates (see encoded-asset.ts). Run
// after ui:css and ui:js, which `bun run ui:assets` does.

import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	brotliCompressSync,
	constants,
	gzipSync,
	zstdCompressSync,
} from "node:zlib";
import { cssNameFor, ENTRIES } from "#src/http/ui/client/index.ts";
import {
	CODING_EXTENSIONS,
	CODINGS,
	type ContentCoding,
} from "#src/http/ui/encoded-asset.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATIC_DIR = path.resolve(HERE, "../src/http/ui/static");
const BROTLI_QUALITY = 11;
const ZSTD_LEVEL = 19;
const GZIP_LEVEL = 9;

const compress: Readonly<
	Record<ContentCoding, (bytes: Uint8Array) => Uint8Array>
> = {
	br: (bytes) =>
		brotliCompressSync(bytes, {
			params: {
				[constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
				[constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
			},
		}),
	zstd: (bytes) =>
		zstdCompressSync(bytes, {
			params: { [constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL },
		}),
	gzip: (bytes) => gzipSync(bytes, { level: GZIP_LEVEL }),
};

const names = [
	"app.css",
	...ENTRIES.flatMap(({ name }) => [name, cssNameFor(name)]),
];

for (const name of names) {
	const source = path.join(STATIC_DIR, name);
	for (const coding of CODINGS) {
		const target = `${source}${CODING_EXTENSIONS[coding]}`;
		if (!existsSync(source)) {
			await rm(target, { force: true });
			continue;
		}
		const bytes = await readFile(source);
		const compressed = compress[coding](bytes);
		await writeFile(target, compressed);
		console.log(`wrote ${target} (${bytes.length} → ${compressed.length})`);
	}
}
