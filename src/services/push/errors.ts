// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Data } from "effect";

// ---------------------------------------------------------------------------
// WebDAV-Push error types
// ---------------------------------------------------------------------------

/**
 * A Web Push cryptographic operation failed. Raised both for key material a
 * client supplied that turns out to be unusable (mapped to 403
 * `invalid-subscription` at registration) and for a failure while encrypting
 * an outgoing message (which invalidates the subscription, per draft
 * section 4.4).
 */
export class PushCryptoError extends Data.TaggedError("PushCryptoError")<{
	readonly operation: string;
	readonly cause: unknown;
}> {}
