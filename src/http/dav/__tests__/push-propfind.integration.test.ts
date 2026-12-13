// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { propfind, singleUser } from "#src/testing/script-runner/fixtures.ts";
import { runScript, stepFailures } from "#src/testing/script-runner/runner.ts";

// ---------------------------------------------------------------------------
// WebDAV-Push service detection (draft sections 2 and 2.1)
// ---------------------------------------------------------------------------

const PROPFIND_PUSH = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:P="https://bitfire.at/webdav-push">
  <D:prop>
    <P:transports/>
    <P:topic/>
    <P:supported-triggers/>
  </D:prop>
</D:propfind>`;

const PROPFIND_ALLPROP_ONLY = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:allprop/>
</D:propfind>`;

describe("WebDAV-Push service detection", () => {
	it("returns all three properties on a calendar collection", async () => {
		expect(
			stepFailures(
				await runScript(
					[
						propfind("/dav/principals/test/cal/primary/", PROPFIND_PUSH, {
							as: "test",
							headers: { Depth: "0" },
							expect: {
								status: 207,
								bodyContains: [
									"https://bitfire.at/webdav-push",
									"topic",
									// A calendar supports both triggers (draft section 5)
									"content-update",
									"property-update",
									// The VAPID key rides in transports, carrying the type
									// attribute section 6.2 makes mandatory
									"p256ecdsa",
									"depth",
									// Attribute plus text content, which nothing else in
									// the DAV responses emits
									'<P:vapid-public-key type="p256ecdsa">',
								],
							},
						}),
					],
					singleUser(),
				),
			),
		).toEqual([]);
	});

	it("returns the properties on a collection home", async () => {
		expect(
			stepFailures(
				await runScript(
					[
						propfind("/dav/principals/test/cal/", PROPFIND_PUSH, {
							as: "test",
							headers: { Depth: "0" },
							expect: { status: 207, bodyContains: "content-update" },
						}),
					],
					singleUser(),
				),
			),
		).toEqual([]);
	});

	it("returns the properties on a principal", async () => {
		expect(
			stepFailures(
				await runScript(
					[
						propfind("/dav/principals/test/", PROPFIND_PUSH, {
							as: "test",
							headers: { Depth: "0" },
							expect: { status: 207, bodyContains: "property-update" },
						}),
					],
					singleUser(),
				),
			),
		).toEqual([]);
	});

	it("keeps the VAPID key out of an allprop response", async () => {
		// Gated like calendar-data: an allprop enumeration would otherwise carry
		// the key on every collection in the home
		expect(
			stepFailures(
				await runScript(
					[
						propfind(
							"/dav/principals/test/cal/primary/",
							PROPFIND_ALLPROP_ONLY,
							{
								as: "test",
								headers: { Depth: "0" },
								expect: { status: 207, bodyNotContains: "p256ecdsa" },
							},
						),
					],
					singleUser(),
				),
			),
		).toEqual([]);
	});
});
