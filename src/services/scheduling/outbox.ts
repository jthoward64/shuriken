// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import { resolveCalendarZone } from "#src/data/icalendar/calendar-zone.ts";
import type { IrDocument } from "#src/data/ir.ts";
import {
	CollectionId,
	type EntityId,
	type PrincipalId,
	UserId,
} from "#src/domain/ids.ts";
import { traced } from "#src/observability/traced.ts";
import {
	buildImipMessage,
	type ImipMethod,
} from "#src/services/imip/build-message.ts";
import { IanaTimezoneService } from "#src/services/timezone/iana.ts";
import { resolveVtimezoneComponent } from "#src/services/timezone/vtimezone-component.ts";
import type { SchedulingDeps } from "./deps.ts";

/** An iTIP message bound for one off-server recipient over iMIP */
export interface OutboundItip {
	readonly method: ImipMethod;
	readonly itipDoc: IrDocument;
	// Whose SMTP profile sends it and whose Inbox it is filed under
	readonly actingPrincipalId: PrincipalId;
	// The calendar holding the object, whose zone floating times are anchored to (RFC 4791 §7.3)
	readonly sourceCollectionId: CollectionId;
	// None when the object no longer exists
	readonly entityId: Option.Option<EntityId>;
	readonly sender: string;
	readonly recipient: string;
}

const MAILTO = /^mailto:/iu;

// The email address of a mailto: cal-address (RFC 6047 §2.3)
const mailboxOf = (calAddress: string): string =>
	calAddress.replace(MAILTO, "");

/** Render an iTIP message and queue it for iMIP delivery; false when the sender has no user or Inbox to send it from */
export const queueImip = traced("SchedulingService.queueImip")(function* (
	deps: SchedulingDeps,
	msg: OutboundItip,
) {
	const senderOpt = yield* deps.principalRepo.findById(msg.actingPrincipalId);
	const inboxOpt = yield* deps.repo.findInbox(msg.actingPrincipalId);
	if (Option.isNone(senderOpt) || Option.isNone(inboxOpt)) {
		yield* Effect.logWarning("scheduling.queueImip: no sender to send from", {
			actingPrincipalId: msg.actingPrincipalId,
			method: msg.method,
		});
		return false;
	}
	const collectionOpt = yield* deps.collectionRepo.findById(
		msg.sourceCollectionId,
	);
	const zone = resolveCalendarZone({
		collectionTzid: Option.getOrUndefined(collectionOpt)?.timezoneTzid,
	});
	const vtimezone = yield* resolveVtimezoneComponent(zone).pipe(
		Effect.provideService(IanaTimezoneService, deps.iana),
	);
	const payload = yield* buildImipMessage({
		method: msg.method,
		components:
			msg.itipDoc.kind === "icalendar" ? msg.itipDoc.root.components : [],
		to: [mailboxOf(msg.recipient)],
		zone,
		vtimezone: Option.getOrNull(vtimezone),
	});
	yield* deps.repo.queueMessage({
		collectionId: CollectionId(inboxOpt.value.id),
		entityId: msg.entityId,
		sender: msg.sender,
		recipient: msg.recipient,
		method: msg.method,
		senderUserId: UserId(senderOpt.value.user.id),
		payload,
		supersedes: true,
	});
	return true;
});
