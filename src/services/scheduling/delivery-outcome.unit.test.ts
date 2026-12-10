// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Option, Result } from "effect";
import { Temporal } from "temporal-polyfill";
import { InternalError } from "#src/domain/errors.ts";
import { classifySend, deliveryFor } from "./delivery-outcome.ts";

const RECIPIENT = "carol@external.test";
const NOW = Temporal.Instant.from("2030-01-01T00:00:00Z");

// An SMTP failure as nodemailer raises it
const smtpError = (responseCode?: number) =>
	Result.fail(
		new InternalError({
			cause: Object.assign(new Error("Can't send mail"), {
				code: "EENVELOPE",
				...(responseCode === undefined ? {} : { responseCode }),
			}),
		}),
	);

const sent = (accepted: ReadonlyArray<string>) =>
	Result.succeed({ accepted, rejected: [], messageId: "<id@test>" });

describe("classifySend", () => {
	it("reads no transport as mail disabled", () => {
		expect(classifySend(Result.succeed(null), RECIPIENT).kind).toBe("disabled");
	});

	it("reads the recipient among the accepted as sent, whatever its case", () => {
		expect(classifySend(sent(["Carol@External.test"]), RECIPIENT).kind).toBe(
			"sent",
		);
	});

	it("reads a send that did not accept the recipient as rejected", () => {
		expect(classifySend(sent([]), RECIPIENT).kind).toBe("rejected");
	});

	it("reads a 5xx reply as permanent and a 4xx one as transient (RFC 5321)", () => {
		expect(classifySend(smtpError(550), RECIPIENT).kind).toBe("rejected");
		expect(classifySend(smtpError(451), RECIPIENT).kind).toBe("transient");
	});

	it("reads a failure with no reply code, such as a dropped connection, as transient", () => {
		expect(classifySend(smtpError(), RECIPIENT).kind).toBe("transient");
	});
});

describe("deliveryFor (RFC 6638 §3.2.9)", () => {
	it("records 1.1 once sent", () => {
		const d = deliveryFor({ kind: "sent" }, 1, NOW);
		expect(d.outcome.kind).toBe("delivered");
		expect(d.scheduleStatus).toEqual(Option.some("1.1"));
	});

	it("fails with 5.2 when the message cannot be delivered", () => {
		for (const result of [
			{ kind: "disabled" as const },
			{ kind: "rejected" as const, reason: "550 no such user" },
		]) {
			const d = deliveryFor(result, 1, NOW);
			expect(d.outcome.kind).toBe("failed");
			expect(d.scheduleStatus).toEqual(Option.some("5.2"));
		}
	});

	it("retries a transient failure after each delay, leaving the status alone", () => {
		const transient = { kind: "transient" as const, reason: "timeout" };
		const delays = [1, 2, 3, 4, 5].map((attempts) => {
			const d = deliveryFor(transient, attempts, NOW);
			expect(d.scheduleStatus).toEqual(Option.none());
			return d.outcome.kind === "retry"
				? NOW.until(d.outcome.at).total("minutes")
				: Number.NaN;
		});
		expect(delays).toEqual([1, 5, 15, 60, 240]);
	});

	it("fails with 5.1 once the retries are spent", () => {
		const d = deliveryFor({ kind: "transient", reason: "timeout" }, 6, NOW);
		expect(d.outcome.kind).toBe("failed");
		expect(d.scheduleStatus).toEqual(Option.some("5.1"));
	});
});
