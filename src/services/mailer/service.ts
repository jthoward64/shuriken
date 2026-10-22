// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Effect } from "effect";
import { Context, Schema } from "effect";
import type { InternalError } from "#src/domain/errors.ts";
import type { UserId } from "#src/domain/ids.ts";

// ---------------------------------------------------------------------------
// MailerService — outbound email transport.
//
// Resolution flow:
//   * `sendForUser` resolves the user's SMTP creds via EmailCredentialService
//     (per-user → server-wide profile → default fallback) and dispatches the
//     message through nodemailer.
//   * `sendRaw` accepts an explicit profile — used by ad-hoc system mailers
//     (e.g. password reset emails not attributable to a user). Currently
//     unused but kept on the shape for future system mail.
//
// Bodies are RFC 5322 compliant. iMIP messages set `headers["Content-Type"]`
// to `text/calendar; method=…; charset=utf-8` and put the VCALENDAR text in
// `text` directly — see `services/imip/build-message.ts`.
// ---------------------------------------------------------------------------

export const MailMessageSchema = Schema.Struct({
	to: Schema.Array(Schema.String),
	subject: Schema.String,
	/** Plain-text body; iMIP messages put VCALENDAR here. */
	text: Schema.String,
	/** Optional structured `Content-Type` override (defaults to text/plain). */
	contentType: Schema.optionalKey(Schema.String),
	/** Optional extra headers (e.g. `Reply-To`). Header names are case-insensitive. */
	extraHeaders: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
	/** Optional inline / multipart alternative HTML. */
	html: Schema.optionalKey(Schema.String),
});

export type MailMessage = Schema.Schema.Type<typeof MailMessageSchema>;

export interface SendOutcome {
	readonly accepted: ReadonlyArray<string>;
	readonly rejected: ReadonlyArray<string>;
	readonly messageId: string | null;
}

export interface MailerServiceShape {
	/**
	 * Resolves the user's SMTP profile and sends the message. Returns
	 * `null` when mail is disabled (no transport available); callers can
	 * distinguish that from a hard failure (which raises InternalError).
	 */
	readonly sendForUser: (
		userId: UserId,
		userEmail: string,
		userDisplayName: string | null,
		message: MailMessage,
	) => Effect.Effect<SendOutcome | null, InternalError>;
}

export class MailerService extends Context.Service<
	MailerService,
	MailerServiceShape
>()("MailerService") {}
