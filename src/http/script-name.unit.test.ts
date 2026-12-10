// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Option } from "effect";
import { resolveDavMount, toInternalDavUrl } from "./script-name.ts";

const PROXY = "10.0.0.5";
const mountFor = (path: string, scriptName: string, ip = PROXY) =>
	resolveDavMount(
		new URL(`https://cloud.example${path}`),
		new Headers({ "X-Script-Name": scriptName }),
		Option.some(ip),
		PROXY,
	);

describe("resolveDavMount", () => {
	it("routes a trusted proxy's mount as /dav and builds hrefs under it", () => {
		const m = mountFor("/caldav/principals/x/", "/caldav");
		expect(m.url.pathname).toBe("/dav/principals/x/");
		expect(m.davRoot).toBe("https://cloud.example/caldav");
	});

	it("ignores the header from anyone else", () => {
		const m = mountFor("/caldav/principals/x/", "/caldav", "203.0.113.9");
		expect(m.url.pathname).toBe("/caldav/principals/x/");
		expect(m.davRoot).toBe("https://cloud.example/dav");
	});

	it("ignores a mount that is not a plain path", () => {
		expect(mountFor("/x/", "/a/../b").davRoot).toBe(
			"https://cloud.example/dav",
		);
	});

	it("keeps a well-known path, so its redirect can point into the mount", () => {
		const m = mountFor("/.well-known/caldav", "/caldav");
		expect(m.url.pathname).toBe("/.well-known/caldav");
		expect(m.davRoot).toBe("https://cloud.example/caldav");
	});
});

describe("toInternalDavUrl", () => {
	it("maps a URL under the public root to /dav", () => {
		expect(
			toInternalDavUrl(
				new URL("https://cloud.example/caldav/principals/x/cal/a/b.ics"),
				"https://cloud.example/caldav",
			).pathname,
		).toBe("/dav/principals/x/cal/a/b.ics");
	});

	it("leaves a URL elsewhere alone", () => {
		const other = new URL("https://elsewhere.example/caldav/x");
		expect(toInternalDavUrl(other, "https://cloud.example/caldav")).toBe(other);
	});
});
