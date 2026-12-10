// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { bundleClient } from "./compile.ts";

// Bundles load as classic <script> tags sharing one global scope, so any
// top-level declaration lets one bundle's minified names replace another's.
const WRAPPED = /^\(\(\)=>\{[\s\S]*\}\)\(\);\s*$/u;

describe("bundleClient", () => {
	it("wraps the bundle so no top-level declaration reaches the global scope", async () => {
		const { js } = await bundleClient({
			entry: new URL("./forms.client.ts", import.meta.url),
		});
		expect(js).toMatch(WRAPPED);
	});
});
