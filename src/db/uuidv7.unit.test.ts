// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { isUuid } from "#src/domain/ids.ts";
import { uuidv7At } from "./uuidv7.ts";

describe("uuidv7At", () => {
	it("puts the 48-bit millisecond timestamp first, big-endian", () => {
		expect(uuidv7At(0x01_23_45_67_89_ab).slice(0, 13)).toBe("01234567-89ab");
	});

	it("sets the version 7 and RFC variant nibbles", () => {
		for (let i = 0; i < 200; i++) {
			const id = uuidv7At(Temporal.Now.instant().epochMilliseconds);
			expect(isUuid(id)).toBe(true);
			expect(id[14]).toBe("7");
			expect("89ab").toContain(id[19]);
		}
	});

	it("differs between ids in the same millisecond", () => {
		const ids = new Set(Array.from({ length: 1000 }, () => uuidv7At(1)));
		expect(ids.size).toBe(1000);
	});
});
