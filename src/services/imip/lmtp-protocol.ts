// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

/** biome-ignore-all lint/style/noMagicNumbers: SMTP/LMTP reply codes are protocol-defined */

const ANGLE_BRACKETED = /<([^>]*)>/u;
// ---------------------------------------------------------------------------
// LMTP protocol state machine (RFC 2033). Pure — no I/O. The Deno listener
// glue in `lmtp-server.ts` feeds bytes in, gets back command results +
// reply lines, and ships them to the socket / inbound processor.
//
// Supported verbs: LHLO, HELO/EHLO (accepted as alias), MAIL, RCPT, DATA,
// RSET, NOOP, QUIT. Multi-recipient delivery: after DATA terminates with
// `<CRLF>.<CRLF>`, the caller must emit one reply per RCPT TO (250 OK /
// 5xx) — that's the LMTP-vs-SMTP difference and matches what postfix /
// dovecot expect when speaking LMTP.
// ---------------------------------------------------------------------------

export type LmtpState =
	| { readonly tag: "Greet" }
	| { readonly tag: "Idle" }
	| {
			readonly tag: "Tx";
			readonly mailFrom: string;
			readonly recipients: ReadonlyArray<string>;
	  }
	| {
			readonly tag: "Data";
			readonly mailFrom: string;
			readonly recipients: ReadonlyArray<string>;
			readonly buffer: string;
			/** Set once `buffer` hits `maxDataBytes` — further lines are dropped
			 * (not appended) to bound memory, but the DATA phase still runs to
			 * its `<CRLF>.<CRLF>` terminator so the connection stays in sync;
			 * DataEnd rejects instead of starting delivery. */
			readonly sizeExceeded: boolean;
	  };

export interface LmtpLimits {
	readonly maxDataBytes: number;
	readonly maxRecipients: number;
}

const DEFAULT_MAX_DATA_BYTES = 25 * 1024 * 1024; // 25 MiB, matches the DAV XML/external-calendar body caps' order of magnitude
const DEFAULT_MAX_RECIPIENTS = 100;

const DEFAULT_LMTP_LIMITS: LmtpLimits = {
	maxDataBytes: DEFAULT_MAX_DATA_BYTES,
	maxRecipients: DEFAULT_MAX_RECIPIENTS,
};

export type LmtpCommand =
	| { readonly tag: "Lhlo"; readonly host: string }
	| { readonly tag: "MailFrom"; readonly addr: string }
	| { readonly tag: "RcptTo"; readonly addr: string }
	| { readonly tag: "DataStart" }
	| { readonly tag: "DataLine"; readonly line: string }
	| { readonly tag: "DataEnd" }
	| { readonly tag: "Rset" }
	| { readonly tag: "Noop" }
	| { readonly tag: "Quit" }
	| { readonly tag: "Bad"; readonly reason: string };

export interface LmtpReply {
	readonly code: number;
	readonly text: string;
}

const ok = (code: number, text: string): LmtpReply => ({ code, text });

const stripAddress = (raw: string): string | null => {
	const m = ANGLE_BRACKETED.exec(raw);
	return m && m[1] !== undefined ? m[1].trim() : null;
};

export const parseCommand = (line: string, inData: boolean): LmtpCommand => {
	if (inData) {
		if (line === ".") {
			return { tag: "DataEnd" };
		}
		// RFC dot-stuffing: a leading `.` is doubled by the sender; we strip
		// the first.
		const unstuffed = line.startsWith("..") ? line.slice(1) : line;
		return { tag: "DataLine", line: unstuffed };
	}
	const upper = line.toUpperCase();
	if (
		upper.startsWith("LHLO ") ||
		upper.startsWith("EHLO ") ||
		upper.startsWith("HELO ")
	) {
		return { tag: "Lhlo", host: line.slice(5).trim() };
	}
	if (upper.startsWith("MAIL FROM:")) {
		const addr = stripAddress(line.slice("MAIL FROM:".length));
		return addr === null
			? { tag: "Bad", reason: "missing <address>" }
			: { tag: "MailFrom", addr };
	}
	if (upper.startsWith("RCPT TO:")) {
		const addr = stripAddress(line.slice("RCPT TO:".length));
		return addr === null
			? { tag: "Bad", reason: "missing <address>" }
			: { tag: "RcptTo", addr };
	}
	if (upper === "DATA") {
		return { tag: "DataStart" };
	}
	if (upper === "RSET") {
		return { tag: "Rset" };
	}
	if (upper === "NOOP") {
		return { tag: "Noop" };
	}
	if (upper === "QUIT") {
		return { tag: "Quit" };
	}
	return { tag: "Bad", reason: `unrecognised: ${upper.split(" ")[0]}` };
};

// Returns the new state plus reply lines to send. For DATA termination the
// caller is responsible for invoking the inbound processor and emitting one
// 250 (or error) per recipient — `apply` only signals "delivery starts now"
// via the second tuple field `data` carrying the buffered message body.
export interface LmtpStep {
	readonly state: LmtpState;
	readonly replies: ReadonlyArray<LmtpReply>;
	/**
	 * Set when DATA finished. The caller must emit one reply line per
	 * recipient (in original order) after processing.
	 */
	readonly delivery?: {
		readonly mailFrom: string;
		readonly recipients: ReadonlyArray<string>;
		readonly body: string;
	};
	readonly close?: boolean;
}

export const initialState: LmtpState = { tag: "Greet" };

export const greeting = (hostname: string): LmtpReply =>
	ok(220, `${hostname} shuriken LMTP ready`);

/** Session-level verbs, answerable from any state (RFC 2033 §4) */
type SessionCommand = Extract<
	LmtpCommand,
	{ tag: "Quit" | "Noop" | "Rset" | "Bad" | "Lhlo" }
>;

/** Envelope verbs that build up a transaction (RFC 2033 §4.2) */
type EnvelopeCommand = Extract<
	LmtpCommand,
	{ tag: "MailFrom" | "RcptTo" | "DataStart" }
>;

/** The verbs seen while the DATA phase is running */
type DataCommand = Extract<LmtpCommand, { tag: "DataLine" | "DataEnd" }>;

/** QUIT/NOOP/RSET/LHLO and unrecognised input, none of which inspect the state */
const applySessionCommand = (
	state: LmtpState,
	cmd: SessionCommand,
	hostname: string,
): LmtpStep => {
	if (cmd.tag === "Quit") {
		return {
			state,
			replies: [ok(221, `${hostname} closing connection`)],
			close: true,
		};
	}
	if (cmd.tag === "Noop") {
		return { state, replies: [ok(250, "OK")] };
	}
	if (cmd.tag === "Rset") {
		return { state: { tag: "Idle" }, replies: [ok(250, "OK")] };
	}
	if (cmd.tag === "Bad") {
		return { state, replies: [ok(500, `Bad command: ${cmd.reason}`)] };
	}
	return {
		state: { tag: "Idle" },
		replies: [ok(250, `${hostname} hello ${cmd.host}`)],
	};
};

/** MAIL FROM / RCPT TO / DATA - the envelope build-up, ordered per RFC 2033 §4.2 */
const applyEnvelopeCommand = (
	state: LmtpState,
	cmd: EnvelopeCommand,
	limits: LmtpLimits,
): LmtpStep => {
	if (cmd.tag === "MailFrom") {
		return {
			state: { tag: "Tx", mailFrom: cmd.addr, recipients: [] },
			replies: [ok(250, "OK")],
		};
	}
	if (cmd.tag === "RcptTo") {
		if (state.tag !== "Tx") {
			return { state, replies: [ok(503, "MAIL FROM first")] };
		}
		if (state.recipients.length >= limits.maxRecipients) {
			return { state, replies: [ok(452, "Too many recipients")] };
		}
		return {
			state: { ...state, recipients: [...state.recipients, cmd.addr] },
			replies: [ok(250, "OK")],
		};
	}
	if (state.tag !== "Tx" || state.recipients.length === 0) {
		return { state, replies: [ok(503, "RCPT TO first")] };
	}
	return {
		state: {
			tag: "Data",
			mailFrom: state.mailFrom,
			recipients: state.recipients,
			buffer: "",
			sizeExceeded: false,
		},
		replies: [ok(354, "End data with <CR><LF>.<CR><LF>")],
	};
};

/** Message lines and the `<CRLF>.<CRLF>` terminator that starts delivery */
const applyDataCommand = (
	state: LmtpState,
	cmd: DataCommand,
	limits: LmtpLimits,
): LmtpStep => {
	if (state.tag !== "Data") {
		return { state, replies: [ok(503, "DATA first")] };
	}
	if (cmd.tag === "DataLine") {
		if (state.sizeExceeded) {
			return { state, replies: [] };
		}
		const nextBuffer = `${state.buffer}${cmd.line}\r\n`;
		if (nextBuffer.length > limits.maxDataBytes) {
			// Drop the buffer now (bound memory) but stay in Data until the
			// client's terminator arrives, so the connection doesn't desync.
			return {
				state: { ...state, buffer: "", sizeExceeded: true },
				replies: [],
			};
		}
		return { state: { ...state, buffer: nextBuffer }, replies: [] };
	}
	if (state.sizeExceeded) {
		return {
			state: { tag: "Idle" },
			replies: [ok(552, "Message size exceeds fixed maximum message size")],
		};
	}
	return {
		state: { tag: "Idle" },
		replies: [],
		delivery: {
			mailFrom: state.mailFrom,
			recipients: state.recipients,
			body: state.buffer,
		},
	};
};

export const apply = (
	state: LmtpState,
	cmd: LmtpCommand,
	hostname: string,
	limits: LmtpLimits = DEFAULT_LMTP_LIMITS,
): LmtpStep => {
	if (
		cmd.tag === "Quit" ||
		cmd.tag === "Noop" ||
		cmd.tag === "Rset" ||
		cmd.tag === "Bad" ||
		cmd.tag === "Lhlo"
	) {
		return applySessionCommand(state, cmd, hostname);
	}
	if (
		cmd.tag === "MailFrom" ||
		cmd.tag === "RcptTo" ||
		cmd.tag === "DataStart"
	) {
		return applyEnvelopeCommand(state, cmd, limits);
	}
	return applyDataCommand(state, cmd, limits);
};

export const formatReply = (reply: LmtpReply): string =>
	`${reply.code} ${reply.text}\r\n`;

// ---------------------------------------------------------------------------
// Per-recipient delivery outcome → LMTP reply.
//
// Extracted so the LMTP server's ordering guarantee (RFC 2033 §4.2 — one
// reply per RCPT TO, in issuance order) can be unit-tested without standing
// up a real socket. The server awaits all delivery tasks then maps outcomes
// to replies via this function in RCPT order.
// ---------------------------------------------------------------------------

export type DeliveryOutcome =
	| { readonly tag: "Applied" }
	| { readonly tag: "UnknownRecipient" }
	| { readonly tag: "MissingCalendar" }
	| { readonly tag: "NotImip" }
	| { readonly tag: "MalformedIcs"; readonly cause: string }
	| { readonly tag: "SenderNotAuthorized" }
	| { readonly tag: "Rejected" };

export const deliveryReply = (
	recipient: string,
	outcome: DeliveryOutcome,
): LmtpReply => {
	switch (outcome.tag) {
		case "Applied":
			return { code: 250, text: `Delivered ${recipient}` };
		case "UnknownRecipient":
			return { code: 550, text: `No such user: ${recipient}` };
		case "MissingCalendar":
			return { code: 550, text: `No primary calendar for ${recipient}` };
		case "NotImip":
			return { code: 550, text: "Not an iMIP message" };
		case "MalformedIcs":
			return { code: 550, text: `Malformed iCalendar: ${outcome.cause}` };
		case "SenderNotAuthorized":
			return { code: 550, text: "Sender not authorized for this event" };
		case "Rejected":
			return { code: 451, text: "Temporary failure" };
	}
};

export const renderDeliveryReplies = (
	recipients: ReadonlyArray<string>,
	outcomes: ReadonlyArray<DeliveryOutcome>,
): ReadonlyArray<LmtpReply> =>
	recipients.map((r, i) =>
		deliveryReply(r, outcomes[i] ?? { tag: "Rejected" }),
	);
