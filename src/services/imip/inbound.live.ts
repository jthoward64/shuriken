// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

/** biome-ignore-all lint/style/useNamingConvention: tagged-union discriminants use _tag */
import { Effect, Layer, Option, Schema } from "effect";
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

/** The text/calendar body of an inbound message, if it carries one */
const findVCalendarPart = (
	parsed: Awaited<ReturnType<typeof simpleParser>>,
): Option.Option<string> => {
	if (parsed.text && VCALENDAR_MARKER.test(parsed.text)) {
		// `simpleParser` puts a text/calendar body into .text when it's the only
		// body part — happy path for our own outbound messages.
		return Option.some(parsed.text);
	}
	for (const att of parsed.attachments ?? []) {
		if ((att.contentType ?? "").toLowerCase().startsWith("text/calendar")) {
			return Option.some(att.content.toString("utf8"));
		}
	}
	return Option.none();
};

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
const decodeImipMessage = Effect.fn("imip.inbound.decodeMessage")(function* (
	rawMessage: string,
) {
	const parsed = yield* Effect.tryPromise({
		try: () => simpleParser(rawMessage),
		catch: (e) => new InternalError({ cause: e }),
	});
	const icsOpt = findVCalendarPart(parsed);
	if (Option.isNone(icsOpt)) {
		return { _tag: "NotImip" as const };
	}
	const doc = yield* decodeICalendar(icsOpt.value).pipe(
		Effect.mapError(
			(e) =>
				new InternalError({
					cause: e instanceof Error ? e : new Error(String(e)),
				}),
		),
	);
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
const deliver = Effect.fn("imip.inbound.deliver")(function* (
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
	readonly rawMessage: string;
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
