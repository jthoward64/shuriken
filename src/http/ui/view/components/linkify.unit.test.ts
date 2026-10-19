// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { linkSegments } from "./linkify.tsx";

describe("linkSegments", () => {
	it("leaves text with no links as one segment", () => {
		expect(linkSegments("standup in room 4")).toEqual([
			{ kind: "text", text: "standup in room 4" },
		]);
	});

	it("drops sentence punctuation after a URL", () => {
		expect(linkSegments("Join at https://meet.example.com/abc.")).toEqual([
			{ kind: "text", text: "Join at " },
			{
				kind: "url",
				text: "https://meet.example.com/abc",
				href: "https://meet.example.com/abc",
			},
			{ kind: "text", text: "." },
		]);
	});

	it("keeps a balanced paren inside a URL and drops an unbalanced one", () => {
		const wiki = "https://en.wikipedia.org/wiki/Foo_(bar)";
		expect(linkSegments(`(see ${wiki})`)).toEqual([
			{ kind: "text", text: "(see " },
			{ kind: "url", text: wiki, href: wiki },
			{ kind: "text", text: ")" },
		]);
	});

	it("links emails, absorbing a mailto: prefix", () => {
		expect(linkSegments("mail a@b.co or mailto:c@d.org,")).toEqual([
			{ kind: "text", text: "mail " },
			{ kind: "email", text: "a@b.co", href: "mailto:a@b.co" },
			{ kind: "text", text: " or " },
			{ kind: "email", text: "mailto:c@d.org", href: "mailto:c@d.org" },
			{ kind: "text", text: "," },
		]);
	});

	it("finds several links on separate lines", () => {
		const kinds = linkSegments("http://a.example\nhttps://b.example")
			.filter((s) => s.kind !== "text")
			.map((s) => s.text);
		expect(kinds).toEqual(["http://a.example", "https://b.example"]);
	});

	it("never links other schemes", () => {
		expect(linkSegments("javascript:alert(1) ftp://x.example")).toEqual([
			{ kind: "text", text: "javascript:alert(1) ftp://x.example" },
		]);
	});
});
