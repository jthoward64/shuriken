// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// processAfterDelete - CANCEL (organizer) or REPLY DECLINED (attendee)
// ---------------------------------------------------------------------------

import { Effect, Option } from "effect";
import type { IrDocument } from "#src/data/ir.ts";
import {
	type CollectionId,
	type EntityId,
	PrincipalId,
} from "#src/domain/ids.ts";
import { traced } from "#src/observability/traced.ts";
import { deliverToInbox } from "./auto-apply.ts";
import type { SchedulingDeps } from "./deps.ts";
import {
	buildItipCancel,
	buildItipReply,
	patchPartstatOf,
} from "./itip-build.ts";
import {
	extractAttendees,
	extractOrganizerCalAddress,
	extractSorUid,
	isSor,
	organizerScheduleAgent,
} from "./itip-extract.ts";
import { queueImip } from "./outbox.ts";
import { actingCalAddress, determineRole } from "./principal-role.ts";

/** The object a DELETE removes and who removes it */
interface DeleteContext {
	readonly actingPrincipalId: PrincipalId;
	readonly entityId: EntityId;
	readonly collectionId: CollectionId;
	readonly doc: IrDocument;
	readonly organizerCalAddress: string;
	readonly uid: string;
}

/** Organizer DELETE: CANCEL the event for every attendee, on-server through their Inbox and off-server over iMIP */
const cancelForAttendees = traced("SchedulingService.cancelForAttendees")(
	function* (deps: SchedulingDeps, ctx: DeleteContext) {
		const { doc, uid } = ctx;
		const cancelDoc = buildItipCancel(doc);
		const serverAttendees = extractAttendees(doc).filter(
			(a) => a.scheduleAgent === "SERVER",
		);
		for (const attendee of serverAttendees) {
			if (
				attendee.calAddress.toLowerCase() ===
				ctx.organizerCalAddress.toLowerCase()
			) {
				continue;
			}
			const recipientOpt = yield* deps.repo.findPrincipalByCalAddress(
				attendee.calAddress,
			);
			if (Option.isSome(recipientOpt)) {
				yield* Effect.ignore(
					deliverToInbox(
						deps,
						PrincipalId(recipientOpt.value.principal.id),
						cancelDoc,
						uid,
					),
				);
			} else {
				yield* Effect.ignore(
					queueImip(deps, {
						method: "CANCEL",
						itipDoc: cancelDoc,
						actingPrincipalId: ctx.actingPrincipalId,
						sourceCollectionId: ctx.collectionId,
						entityId: Option.some(ctx.entityId),
						sender: ctx.organizerCalAddress,
						recipient: attendee.calAddress,
					}),
				);
			}
		}
	},
);

/** Attendee DELETE: REPLY DECLINED to the organizer, through their Inbox or over iMIP */
const declineForAttendee = traced("SchedulingService.declineForAttendee")(
	function* (deps: SchedulingDeps, ctx: DeleteContext) {
		const myAddrOpt = yield* actingCalAddress(deps, ctx.actingPrincipalId);
		if (Option.isNone(myAddrOpt)) {
			return;
		}
		const myAddr = myAddrOpt.value;
		const isAttendee = extractAttendees(ctx.doc).some(
			(a) => a.calAddress.toLowerCase() === myAddr.toLowerCase(),
		);
		if (!isAttendee) {
			return;
		}
		const replyDoc = buildItipReply(
			patchPartstatOf(ctx.doc, myAddr, "DECLINED"),
			myAddr,
		);
		const organizerOpt = yield* deps.repo.findPrincipalByCalAddress(
			ctx.organizerCalAddress,
		);
		if (Option.isSome(organizerOpt)) {
			yield* Effect.ignore(
				deliverToInbox(
					deps,
					PrincipalId(organizerOpt.value.principal.id),
					replyDoc,
					ctx.uid,
				),
			);
			return;
		}
		yield* Effect.ignore(
			queueImip(deps, {
				method: "REPLY",
				itipDoc: replyDoc,
				actingPrincipalId: ctx.actingPrincipalId,
				sourceCollectionId: ctx.collectionId,
				entityId: Option.some(ctx.entityId),
				sender: myAddr,
				recipient: ctx.organizerCalAddress,
			}),
		);
	},
);

export const processAfterDelete = traced(
	"SchedulingService.processAfterDelete",
)(function* (
	deps: SchedulingDeps,
	opts: {
		actingPrincipalId: PrincipalId;
		entityId: EntityId;
		collectionId: CollectionId;
		doc: IrDocument;
		suppressReply: boolean;
	},
) {
	yield* Effect.annotateCurrentSpan({
		"scheduling.principal_id": opts.actingPrincipalId,
		"scheduling.is_sor": isSor(opts.doc),
	});
	yield* Effect.logTrace("scheduling.processAfterDelete", {
		actingPrincipalId: opts.actingPrincipalId,
		suppressReply: opts.suppressReply,
	});

	if (!isSor(opts.doc)) {
		return;
	}
	const organizerCalAddress = extractOrganizerCalAddress(opts.doc);
	const uid = extractSorUid(opts.doc);
	if (!(organizerCalAddress && uid)) {
		return;
	}

	const role = yield* determineRole(
		deps,
		opts.actingPrincipalId,
		organizerCalAddress,
	);
	const ctx: DeleteContext = {
		actingPrincipalId: opts.actingPrincipalId,
		entityId: opts.entityId,
		collectionId: opts.collectionId,
		doc: opts.doc,
		organizerCalAddress,
		uid,
	};
	if (role === "organizer") {
		yield* cancelForAttendees(deps, ctx);
	} else if (
		role === "attendee" &&
		!opts.suppressReply &&
		organizerScheduleAgent(opts.doc) === "SERVER"
	) {
		yield* declineForAttendee(deps, ctx);
	}
});
