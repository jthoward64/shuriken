// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Byte-array helpers for the Web Crypto call sites.
//
// Web Crypto's `BufferSource` only accepts a view over a real `ArrayBuffer`,
// not the `ArrayBufferLike` that `new Uint8Array(n)` and array spreads infer.
// `CryptoBytes` names that narrower shape once so the crypto paths do not
// repeat the annotation, and the constructors below produce it.
// ---------------------------------------------------------------------------

export type CryptoBytes = Uint8Array<ArrayBuffer>;

const ENCODER = new TextEncoder();

/** Allocates `length` zeroed bytes */
export const allocBytes = (length: number): CryptoBytes =>
	new Uint8Array(new ArrayBuffer(length));

/** Copies an existing view into a freshly allocated buffer */
export const copyBytes = (source: Uint8Array): CryptoBytes => {
	const out = allocBytes(source.length);
	out.set(source);
	return out;
};

/** Concatenates byte arrays in order */
export const concatBytes = (
	...parts: ReadonlyArray<Uint8Array>
): CryptoBytes => {
	const out = allocBytes(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
};

/** UTF-8 encodes a string */
export const utf8Bytes = (value: string): CryptoBytes =>
	copyBytes(ENCODER.encode(value));

/** Fills `length` bytes from the platform CSPRNG */
export const randomBytes = (length: number): CryptoBytes =>
	crypto.getRandomValues(allocBytes(length));

/** A copy of `source[start, end)`, in the shape Web Crypto accepts */
export const sliceBytes = (
	source: Uint8Array,
	start: number,
	end?: number,
): CryptoBytes => copyBytes(source.subarray(start, end));
