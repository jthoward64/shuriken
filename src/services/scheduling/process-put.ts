// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// processAfterPut - implicit scheduling triggered by a PUT (RFC 6638 §3.2)
// ---------------------------------------------------------------------------

import { Effect, Option } from "effect";
import type { IrDocument } from "#src/data/ir.ts";
import {
	type CollectionId,
	type EntityId,
	type InstanceId,
	PrincipalId,
} from "#src/domain/ids.ts";
import { traced } from "#src/observability/traced.ts";
import { deliverToInbox } from "./auto-apply.ts";
import type { SchedulingDeps } from "./deps.ts";
import {
	buildItipCancel,
	buildItipReply,
	buildItipRequest,
} from "./itip-build.ts";
import {
	extractAttendees,
	extractOrganizerCalAddress,
	extractSorUid,
	isSor,
	organizerScheduleAgent,
} from "./itip-extract.ts";
import { queueImip } from "./outbox.ts";
import { patchScheduleStatuses, type ScheduleStatusPatch } from "./persist.ts";
import { actingCalAddress, determineRole } from "./principal-role.ts";
import { reviseSequences } from "./sequence.ts";
import {
	SCHED_STATUS_DELIVERED,
	SCHED_STATUS_FAILED,
	SCHED_STATUS_NO_ROUTE,
	SCHED_STATUS_PENDING,
} from "./sor-patch.ts";
import type { AttendeeInfo, SchedulingRole } from "./types.ts";

/** What the organizer and attendee branches both need about the resource being put */
interface PutContext {
	readonly actingPrincipalId: PrincipalId;
	readonly entityId: EntityId;
	readonly sourceCollectionId: CollectionId;
	readonly uid: string;
	readonly organizerCalAddress: string;
	readonly doc: IrDocument;
	readonly previousDoc: Option.Option<IrDocument>;
}

/** The SERVER-agent attendees of a document (RFC 6638 §7.1) */
const serverAttendeesOf = (doc: IrDocument): ReadonlyArray<AttendeeInfo> =>
	extractAttendees(doc).filter((a) => a.scheduleAgent === "SERVER");

/** Log a failed inbox delivery and report the attendee as undelivered */
const logDeliveryFailure = traced("SchedulingService.logDeliveryFailure")(
	function* (calAddress: string, cause: unknown) {
		yield* Effect.logWarning("scheduling.processAfterPut: delivery failed", {
			attendee: calAddress,
			cause,
		});
		return "no-inbox" as const;
	},
);

/** A PUT context plus the REQUEST built once for all of the event's attendees */
interface OrganizerContext extends PutContext {
	readonly requestDoc: IrDocument;
}

/** Deliver the REQUEST to an on-server attendee; the SCHEDULE-STATUS its outcome earns */
const notifyServerAttendee = traced("SchedulingService.notifyServerAttendee")(
	function* (
		deps: SchedulingDeps,
		ctx: OrganizerContext,
		recipientPrincipalId: PrincipalId,
		attendee: AttendeeInfo,
	) {
		const delivery = yield* deliverToInbox(
			deps,
			recipientPrincipalId,
			ctx.requestDoc,
			ctx.uid,
		).pipe(
			Effect.catch((cause) => logDeliveryFailure(attendee.calAddress, cause)),
		);
		return delivery === "delivered"
			? SCHED_STATUS_DELIVERED
			: SCHED_STATUS_FAILED;
	},
);

/** Queue the REQUEST for an off-server attendee over iMIP; pending when queued, undeliverable when it could not be */
const queueExternalAttendee = traced("SchedulingService.queueExternalAttendee")(
	function* (
		deps: SchedulingDeps,
		ctx: OrganizerContext,
		attendee: AttendeeInfo,
	) {
		const queued = yield* queueImip(deps, {
			method: "REQUEST",
			itipDoc: ctx.requestDoc,
			actingPrincipalId: ctx.actingPrincipalId,
			sourceCollectionId: ctx.sourceCollectionId,
			entityId: Option.some(ctx.entityId),
			sender: ctx.organizerCalAddress,
			recipient: attendee.calAddress,
		}).pipe(Effect.orElseSucceed(() => false));
		return queued ? SCHED_STATUS_PENDING : SCHED_STATUS_NO_ROUTE;
	},
);

/** Send a CANCEL to every attendee dropped from the event by this update */
const cancelRemovedAttendees = traced(
	"SchedulingService.cancelRemovedAttendees",
)(function* (
	deps: SchedulingDeps,
	ctx: PutContext,
	removed: ReadonlyArray<AttendeeInfo>,
) {
	const cancelDoc = buildItipCancel(
		Option.getOrElse(ctx.previousDoc, () => ctx.doc),
	);
	for (const attendee of removed) {
		const recipientOpt = yield* deps.repo.findPrincipalByCalAddress(
			attendee.calAddress,
		);
		if (Option.isSome(recipientOpt)) {
			yield* Effect.ignore(
				deliverToInbox(
					deps,
					PrincipalId(recipientOpt.value.principal.id),
					cancelDoc,
					ctx.uid,
				),
			);
		} else {
			yield* Effect.ignore(
				queueImip(deps, {
					method: "CANCEL",
					itipDoc: cancelDoc,
					actingPrincipalId: ctx.actingPrincipalId,
					sourceCollectionId: ctx.sourceCollectionId,
					entityId: Option.some(ctx.entityId),
					sender: ctx.organizerCalAddress,
					recipient: attendee.calAddress,
				}),
			);
		}
	}
});

/** Organizer PUT: REQUEST the current attendees and CANCEL the removed ones */
const processOrganizerPut = traced("SchedulingService.processOrganizerPut")(
	function* (deps: SchedulingDeps, base: PutContext) {
		const ctx: OrganizerContext = {
			...base,
			requestDoc: buildItipRequest(base.doc),
		};
		const serverAttendees = serverAttendeesOf(ctx.doc);
		const statuses: Array<ScheduleStatusPatch> = [];

		for (const attendee of serverAttendees) {
			// The Organizer holds the master copy and is not sent an iTIP REQUEST
			// for their own event (RFC 5546 §3.2; RFC 6638 §3.2.2). Skipping
			// self-delivery also avoids redundantly auto-applying the REQUEST back
			// onto the Organizer's own scheduling object resource.
			if (
				attendee.calAddress.toLowerCase() ===
				ctx.organizerCalAddress.toLowerCase()
			) {
				continue;
			}
			const recipientOpt = yield* deps.repo.findPrincipalByCalAddress(
				attendee.calAddress,
			);
			const status = Option.isSome(recipientOpt)
				? yield* notifyServerAttendee(
						deps,
						ctx,
						PrincipalId(recipientOpt.value.principal.id),
						attendee,
					)
				: yield* queueExternalAttendee(deps, ctx, attendee);
			statuses.push({
				property: "ATTENDEE",
				calAddress: attendee.calAddress,
				status,
			});
		}
		yield* Effect.ignore(patchScheduleStatuses(deps, ctx.entityId, statuses));

		const currAddresses = new Set(
			serverAttendees.map((a) => a.calAddress.toLowerCase()),
		);
		const removedAttendees = Option.match(ctx.previousDoc, {
			onNone: (): ReadonlyArray<AttendeeInfo> => [],
			onSome: (prev) =>
				serverAttendeesOf(prev).filter(
					(a) => !currAddresses.has(a.calAddress.toLowerCase()),
				),
		});
		if (removedAttendees.length > 0) {
			yield* cancelRemovedAttendees(deps, ctx, removedAttendees);
		}
	},
);

/** The acting attendee's PARTSTAT before and after this update */
const partstatChange = (
	ctx: PutContext,
	myAddr: string,
): { readonly previous: string | undefined; readonly current: string } => ({
	previous: Option.getOrUndefined(
		Option.map(
			ctx.previousDoc,
			(prev) =>
				extractAttendees(prev).find(
					(a) => a.calAddress.toLowerCase() === myAddr.toLowerCase(),
				)?.partstat,
		),
	),
	current:
		serverAttendeesOf(ctx.doc).find(
			(a) => a.calAddress.toLowerCase() === myAddr.toLowerCase(),
		)?.partstat ?? "NEEDS-ACTION",
});

/** Route an attendee's REPLY to the organizer's inbox, or queue it for iMIP */
const sendReplyToOrganizer = traced("SchedulingService.sendReplyToOrganizer")(
	function* (deps: SchedulingDeps, ctx: PutContext, myAddr: string) {
		const organizerOpt = yield* deps.repo.findPrincipalByCalAddress(
			ctx.organizerCalAddress,
		);
		if (Option.isSome(organizerOpt)) {
			yield* Effect.ignore(
				deliverToInbox(
					deps,
					PrincipalId(organizerOpt.value.principal.id),
					buildItipReply(ctx.doc, myAddr),
					ctx.uid,
				),
			);
			return;
		}
		yield* Effect.ignore(
			queueImip(deps, {
				method: "REPLY",
				itipDoc: buildItipReply(ctx.doc, myAddr),
				actingPrincipalId: ctx.actingPrincipalId,
				sourceCollectionId: ctx.sourceCollectionId,
				entityId: Option.some(ctx.entityId),
				sender: myAddr,
				recipient: ctx.organizerCalAddress,
			}),
		);
	},
);

/** Attendee PUT: REPLY to the organizer when the acting attendee's PARTSTAT moved */
const processAttendeePut = traced("SchedulingService.processAttendeePut")(
	function* (deps: SchedulingDeps, ctx: PutContext) {
		const myAddrOpt = yield* actingCalAddress(deps, ctx.actingPrincipalId);
		if (Option.isNone(myAddrOpt)) {
			return;
		}
		const myAddr = myAddrOpt.value;
		const partstat = partstatChange(ctx, myAddr);
		if (
			partstat.previous !== partstat.current ||
			Option.isNone(ctx.previousDoc)
		) {
			yield* sendReplyToOrganizer(deps, ctx, myAddr);
		}
	},
);

/**
 * Decide the Schedule-Tag for this PUT.
 *
 * NOTE — intentional deviation. A *strict* reading of RFC 6638 §3.2.10
 * (Attendee rule 3) and the reference implementation (Apple CalendarServer)
 * both say a direct/explicit PUT — even one that only changes the Attendee's
 * PARTSTAT — MUST mint a fresh Schedule-Tag; the tag is only held stable for
 * server-internal iTIP processing. We deliberately keep it stable for an
 * Attendee's PARTSTAT-style update instead, matching the de-facto caldav
 * ecosystem convention probed by caldav-server-tester
 * (`scheduling.schedule-tag.stable-partstat`): holding the tag avoids breaking
 * other clients' If-Schedule-Tag-Match conditional PUTs across concurrent
 * RSVPs. validateSchedulingChange has already restricted an Attendee's edit to
 * attendee-mutable properties (PARTSTAT, VALARM, TRANSP, …), so every
 * Attendee-role update reaching here is treated as tag-stable. Organizer
 * changes, and brand-new resources, always get a fresh tag.
 */
const decideScheduleTag = (
	role: SchedulingRole,
	previousDoc: Option.Option<IrDocument>,
	previousScheduleTag: Option.Option<string>,
): { readonly tag: string; readonly preserved: boolean } => {
	const existingTag = Option.getOrUndefined(previousScheduleTag);
	const preserved =
		role === "attendee" &&
		Option.isSome(previousDoc) &&
		existingTag !== undefined;
	return {
		tag:
			preserved && existingTag !== undefined
				? existingTag
				: crypto.randomUUID(),
		preserved,
	};
};

export const processAfterPut = traced("SchedulingService.processAfterPut")(
	function* (
		deps: SchedulingDeps,
		opts: {
			actingPrincipalId: PrincipalId;
			entityId: EntityId;
			instanceId: InstanceId;
			collectionId: CollectionId;
			doc: IrDocument;
			previousDoc: Option.Option<IrDocument>;
			previousScheduleTag: Option.Option<string>;
			suppressReply: boolean;
		},
	) {
		yield* Effect.annotateCurrentSpan({
			"scheduling.principal_id": opts.actingPrincipalId,
			"scheduling.entity_id": opts.entityId,
			"scheduling.instance_id": opts.instanceId,
			"scheduling.is_sor": isSor(opts.doc),
		});
		yield* Effect.logTrace("scheduling.processAfterPut", {
			actingPrincipalId: opts.actingPrincipalId,
			entityId: opts.entityId,
			instanceId: opts.instanceId,
			suppressReply: opts.suppressReply,
			hasPreviousDoc: Option.isSome(opts.previousDoc),
		});

		// An object that stops being a scheduling object still CANCELs the attendees it had (RFC 6638 §3.2.1.2)
		const stillSor = isSor(opts.doc);
		const schedulingDoc = stillSor
			? Option.some(opts.doc)
			: Option.filter(opts.previousDoc, isSor);
		if (Option.isNone(schedulingDoc)) {
			return Option.none<string>();
		}
		const organizerCalAddress = extractOrganizerCalAddress(schedulingDoc.value);
		const uid = extractSorUid(schedulingDoc.value);
		if (!(organizerCalAddress && uid)) {
			return Option.none<string>();
		}

		const role = yield* determineRole(
			deps,
			opts.actingPrincipalId,
			organizerCalAddress,
		);
		const scheduleTag = decideScheduleTag(
			role,
			opts.previousDoc,
			opts.previousScheduleTag,
		);

		const ctx: PutContext = {
			actingPrincipalId: opts.actingPrincipalId,
			entityId: opts.entityId,
			sourceCollectionId: opts.collectionId,
			uid,
			organizerCalAddress,
			doc: opts.doc,
			previousDoc: opts.previousDoc,
		};

		if (!stillSor) {
			if (role === "organizer") {
				yield* processOrganizerPut(deps, ctx);
			}
			return Option.none<string>();
		}

		if (role === "organizer") {
			yield* processOrganizerPut(deps, ctx);
		} else if (
			role === "attendee" &&
			!opts.suppressReply &&
			organizerScheduleAgent(opts.doc) === "SERVER"
		) {
			yield* processAttendeePut(deps, ctx);
		}

		// When preserving the tag (attendee RSVP), the stored value already equals
		// `scheduleTag`; skip the write so we don't churn updated_at.
		if (!scheduleTag.preserved) {
			yield* Effect.ignore(
				deps.repo.updateScheduleTag(opts.instanceId, scheduleTag.tag),
			);
		}
		return Option.some(scheduleTag.tag);
	},
);

/** The organizer's update with SEQUENCE raised where RFC 5546 §2.1.4 requires; anyone else's unchanged */
export const reviseOrganizerChange = traced(
	"SchedulingService.reviseOrganizerChange",
)(function* (
	deps: SchedulingDeps,
	opts: {
		actingPrincipalId: PrincipalId;
		oldDoc: IrDocument;
		newDoc: IrDocument;
	},
) {
	const organizer = extractOrganizerCalAddress(opts.newDoc);
	if (!(isSor(opts.newDoc) && organizer)) {
		return opts.newDoc;
	}
	const role = yield* determineRole(deps, opts.actingPrincipalId, organizer);
	return role === "organizer"
		? reviseSequences(opts.oldDoc, opts.newDoc)
		: opts.newDoc;
});
