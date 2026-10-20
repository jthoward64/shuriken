// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Option } from "effect";
import { Temporal } from "temporal-polyfill";
import type { ReplyStamp } from "./types.ts";

// An absent DTSTAMP sorts earliest; two absent ones cannot be ordered, so the later arrival wins
const isLaterStamp = (
	previous: Option.Option<Temporal.Instant>,
	incoming: Option.Option<Temporal.Instant>,
): boolean =>
	Option.match(incoming, {
		onNone: () => Option.isNone(previous),
		onSome: (next) =>
			Option.match(previous, {
				onNone: () => true,
				onSome: (prev) => Temporal.Instant.compare(next, prev) > 0,
			}),
	});

/** Whether a REPLY supersedes the last one applied for the same attendee and instance (RFC 5546 §2.1.5 rules 3 and 4) */
export const isNewerReply = (
	last: Option.Option<ReplyStamp>,
	incoming: ReplyStamp,
): boolean =>
	Option.match(last, {
		onNone: () => true,
		onSome: (prev) =>
			incoming.sequence === prev.sequence
				? isLaterStamp(prev.dtstamp, incoming.dtstamp)
				: incoming.sequence > prev.sequence,
	});
