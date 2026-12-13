// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

/** biome-ignore-all lint/style/useNamingConvention: tagged-union discriminants use _tag */
import { Effect, Layer, Option, Result, Schema } from "effect";
import { simpleParser } from "mailparser";
import { AppConfigService } from "#src/config.ts";
import { decodeICalendar } from "#src/data/icalendar/codec.ts";
import { editTargetOf } from "#src/data/icalendar/series.ts";
import type { IrComponent, IrDocument } from "#src/data/ir.ts";
import {
	type DatabaseError,
	type DavError,
	InternalError,
} from "#src/domain/errors.ts";
import { PrincipalId } from "#src/domain/ids.ts";
import { parseEmail } from "#src/domain/types/strings.ts";
import { traced } from "#src/observability/traced.ts";
import { SchedulingService } from "#src/services/scheduling/service.ts";
import { UserRepository } from "#src/services/user/repository.ts";
import { originatorsAuthenticated } from "./authentication-results.ts";
import {
	extractAttendeeAddresses,
	extractOrganizerAddress,
} from "./build-message.ts";
import type { ImipInboundOutcome } from "./inbound.ts";
import { ImipInboundService } from "./inbound.ts";

const VCALENDAR_MARKER = /BEGIN:VCALENDAR/iu;

// ---------------------------------------------------------------------------
// Live ImipInboundService — see inbound.ts for the contract.
//
// Every iTIP method is delivered through SchedulingService, as an on-server
// message is: into the recipient's scheduling Inbox and applied to their
// calendars (RFC 6638 §4). A REPLY must be addressed to the event's
// organizer.
// ---------------------------------------------------------------------------

// The attachments mailparser found, decoded since the package ships no types
const decodeAttachments = Schema.decodeUnknownOption(
	Schema.Array(
		Schema.Struct({
			contentType: Schema.optional(Schema.String),
			content: Schema.instanceOf(Uint8Array),
			headers: Schema.instanceOf(Map),
		}),
	),
);

// A part's Content-Type parameters, as mailparser exposes them
const decodeContentType = Schema.decodeUnknownOption(
	Schema.Struct({
		params: Schema.Struct({ charset: Schema.optional(Schema.String) }),
	}),
);

/** The calendar text of an inbound message, decoded in the charset its part declares (UTF-8 when it names none or one the platform lacks) */
const findVCalendarPart = traced("imip.inbound.findVCalendarPart")(function* (
	parsed: Awaited<ReturnType<typeof simpleParser>>,
) {
	if (parsed.text && VCALENDAR_MARKER.test(parsed.text)) {
		return Option.some(parsed.text);
	}
	const found = Option.flatMap(
		decodeAttachments(parsed.attachments),
		(attachments) =>
			Option.fromNullishOr(
				attachments.find((a) =>
					(a.contentType ?? "").toLowerCase().startsWith("text/calendar"),
				),
			),
	);
	if (Option.isNone(found)) {
		return Option.none<string>();
	}
	const att = found.value;
	const charset = Option.getOrElse(
		Option.flatMap(decodeContentType(att.headers.get("content-type")), (ct) =>
			Option.fromNullishOr(ct.params.charset),
		),
		() => "utf-8",
	);
	const decoder = yield* Effect.try(() => new TextDecoder(charset)).pipe(
		Effect.catch(() => Effect.succeed(new TextDecoder())),
	);
	return Option.some(decoder.decode(att.content));
});

/** The VEVENT an invitation describes: the series master, else its only occurrence */
const veventOf = (root: IrComponent): Option.Option<IrComponent> =>
	editTargetOf(root, "VEVENT");

/** The VCALENDAR METHOD, upper-cased */
const methodOf = (root: IrComponent): Option.Option<string> => {
	const p = root.properties.find((pp) => pp.name === "METHOD");
	return p?.value.type === "TEXT"
		? Option.some(p.value.value.toUpperCase())
		: Option.none();
};

/** The VEVENT's UID */
const uidOf = (vevent: IrComponent): Option.Option<string> => {
	const p = vevent.properties.find((pp) => pp.name === "UID");
	if (p?.value.type === "TEXT" || p?.value.type === "URI") {
		return Option.some(p.value.value);
	}
	return Option.none();
};

// The raw header lines of a mailparser result; the package ships no types
const decodeHeaderLines = Schema.decodeUnknownOption(
	Schema.Struct({
		headerLines: Schema.Array(
			Schema.Struct({ key: Schema.String, line: Schema.String }),
		),
	}),
);

/** The value of every Authentication-Results header field, unfolded */
const authenticationResultsOf = (parsed: unknown): ReadonlyArray<string> =>
	Option.match(decodeHeaderLines(parsed), {
		onNone: () => [],
		onSome: ({ headerLines }) =>
			headerLines
				.filter((l) => l.key.toLowerCase() === "authentication-results")
				.map((l) =>
					l.line
						.slice(l.line.indexOf(":") + 1)
						.replace(/\r?\n[ \t]+/gu, " ")
						.trim(),
				),
	});

/** Who a message speaks for (RFC 6047 §2): every ATTENDEE of a REPLY, else the ORGANIZER */
const originatorsOf = (payload: ImipPayload): ReadonlyArray<string> =>
	payload.method === "REPLY"
		? payload.doc.root.components
				.filter((c) => c.name === "VEVENT")
				.flatMap(extractAttendeeAddresses)
		: Option.toArray(extractOrganizerAddress(payload.vevent));

/** The decoded scheduling content of an inbound iMIP message */
interface ImipPayload {
	readonly method: string;
	readonly vevent: IrComponent;
	readonly uid: string;
	readonly doc: IrDocument;
	// Raw values of its Authentication-Results header fields, unfolded
	readonly authenticationResults: ReadonlyArray<string>;
}

/** Decode the MIME message down to its iMIP payload, or say why it is unusable */
const decodeImipMessage = traced("imip.inbound.decodeMessage")(function* (
	rawMessage: Uint8Array,
) {
	const parsed = yield* Effect.tryPromise({
		// mailparser reads a string as UTF-8; the MIME charset only applies to raw bytes
		try: () => simpleParser(Buffer.from(rawMessage)),
		catch: (e) => new InternalError({ cause: e }),
	});
	const icsOpt = yield* findVCalendarPart(parsed);
	if (Option.isNone(icsOpt)) {
		return { _tag: "NotImip" as const };
	}
	// Unparseable calendar data never becomes valid on a retry, so it is a permanent refusal
	const decodedDoc = yield* Effect.result(decodeICalendar(icsOpt.value));
	if (Result.isFailure(decodedDoc)) {
		return {
			_tag: "MalformedIcs" as const,
			cause: "unparseable iCalendar",
		};
	}
	const doc = decodedDoc.success;
	const method = methodOf(doc.root);
	const veventOpt = veventOf(doc.root);
	if (Option.isNone(veventOpt) || Option.isNone(method)) {
		return { _tag: "MalformedIcs" as const, cause: "no METHOD or VEVENT" };
	}
	const uid = uidOf(veventOpt.value);
	if (Option.isNone(uid)) {
		return { _tag: "MalformedIcs" as const, cause: "no UID" };
	}
	const payload: ImipPayload = {
		method: method.value,
		vevent: veventOpt.value,
		uid: uid.value,
		doc,
		authenticationResults: authenticationResultsOf(parsed),
	};
	return payload;
});

/** Whether a REPLY is addressed to the organizer of the event it answers */
const isReplyToOrganizer = (
	payload: ImipPayload,
	recipientEmail: string,
): boolean =>
	payload.method !== "REPLY" ||
	Option.contains(
		extractOrganizerAddress(payload.vevent),
		recipientEmail.toLowerCase(),
	);

/** Hand the message to scheduling as an on-server one would be; REQUEST and CANCEL are refused there unless they come from the organizer of the recipient's copy */
const deliver = traced("imip.inbound.deliver")(function* (
	recipientPrincipalId: PrincipalId,
	recipientEmail: string,
	payload: ImipPayload,
) {
	const refused = {
		_tag: "SenderNotAuthorized" as const,
		recipientEmail,
		uid: payload.uid,
	};
	if (!isReplyToOrganizer(payload, recipientEmail)) {
		return refused;
	}
	const scheduling = yield* SchedulingService;
	const delivery = yield* scheduling.deliverIncoming({
		recipientPrincipalId,
		doc: payload.doc,
		uid: payload.uid,
	});
	if (delivery === "refused") {
		return refused;
	}
	if (delivery === "no-inbox") {
		return { _tag: "MissingCalendar" as const, recipientEmail };
	}
	return {
		_tag: "Applied" as const,
		method: payload.method,
		recipientEmail,
		uid: payload.uid,
	};
});

const process_ = (input: {
	readonly recipientEmail: string;
	readonly rawMessage: Uint8Array;
}): Effect.Effect<
	ImipInboundOutcome,
	DatabaseError | DavError | InternalError,
	AppConfigService | SchedulingService | UserRepository
> =>
	Effect.gen(function* () {
		const userRepo = yield* UserRepository;

		// 1. Recipient lookup (case-insensitive on email).
		const userOpt = yield* userRepo.findByEmail(
			parseEmail(input.recipientEmail),
		);
		if (Option.isNone(userOpt)) {
			return {
				_tag: "UnknownRecipient" as const,
				recipientEmail: input.recipientEmail,
			};
		}
		const recipient = userOpt.value;
		// Tag once for telemetry; not relied on later.
		yield* Effect.annotateCurrentSpan({
			"imip.recipient_user_id": recipient.user.id,
		});

		// 2. Parse MIME → find VCALENDAR text → decode IR.
		const decoded = yield* decodeImipMessage(input.rawMessage);
		if ("_tag" in decoded) {
			return decoded;
		}
		const config = yield* AppConfigService;
		if (
			!originatorsAuthenticated(
				config.mail.imipTrustedAuthservIds,
				decoded.authenticationResults,
				originatorsOf(decoded),
			)
		) {
			yield* Effect.logInfo("imip.inbound: originator not authenticated", {
				method: decoded.method,
				uid: decoded.uid,
			});
			return {
				_tag: "SenderNotAuthorized" as const,
				recipientEmail: input.recipientEmail,
				uid: decoded.uid,
			};
		}
		return yield* deliver(
			PrincipalId(recipient.principal.id),
			input.recipientEmail,
			decoded,
		);
	});

export const ImipInboundServiceLive = Layer.effect(
	ImipInboundService,
	Effect.gen(function* () {
		const context = yield* Effect.context<
			AppConfigService | SchedulingService | UserRepository
		>();
		return {
			process: (input) => process_(input).pipe(Effect.provideContext(context)),
		};
	}),
);
