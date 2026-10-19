// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Option } from "effect";
import {
	buildKeyRotationMessage,
	buildPushMessage,
	type PushMessage,
} from "./message.ts";

const TOPIC = "O7M1nQ7cKkKTKsoS_j6Z3w";

const build = (message: PushMessage): string =>
	Effect.runSync(buildPushMessage(message));

const keyRotationXml = (): string => Effect.runSync(buildKeyRotationMessage());

describe("buildPushMessage", () => {
	it("carries the topic and the post-change sync token", () => {
		const xml = build({
			topic: TOPIC,
			contentUpdate: Option.some({ syncToken: Option.some(10) }),
			propertyUpdate: false,
		});
		expect(xml).toContain('xmlns:P="https://bitfire.at/webdav-push"');
		expect(xml).toContain(`<P:topic>${TOPIC}</P:topic>`);
		expect(xml).toContain(
			"<D:sync-token>urn:ietf:params:xml:ns:sync:10</D:sync-token>",
		);
		expect(xml).not.toContain("property-update");
	});

	it("omits the sync token for a resource that has none", () => {
		const xml = build({
			topic: TOPIC,
			contentUpdate: Option.some({ syncToken: Option.none() }),
			propertyUpdate: false,
		});
		expect(xml).toContain("<P:content-update/>");
		expect(xml).not.toContain("sync-token");
	});

	it("signals a property update on its own", () => {
		const xml = build({
			topic: TOPIC,
			contentUpdate: Option.none(),
			propertyUpdate: true,
		});
		expect(xml).toContain("<P:property-update/>");
		expect(xml).not.toContain("content-update");
	});

	it("merges both kinds into one message", () => {
		// Section 4.3: merging must not drop the fact that properties changed
		const xml = build({
			topic: TOPIC,
			contentUpdate: Option.some({ syncToken: Option.some(42) }),
			propertyUpdate: true,
		});
		expect(xml).toContain("sync-token");
		expect(xml).toContain("<P:property-update/>");
	});
});

describe("buildKeyRotationMessage", () => {
	it("names the transports property and carries no topic", () => {
		const xml = keyRotationXml();
		expect(xml).toContain("<P:transports/>");
		expect(xml).toContain("<D:prop>");
		expect(xml).not.toContain("topic");
	});
});
