// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Inbox delivery and automatic processing of incoming iTIP messages
// (RFC 6638 §4). Each message updates or creates the matching scheduling object
// resource on the recipient's calendars, alongside the Inbox indicator copy.
// ---------------------------------------------------------------------------

import { Effect, Option } from "effect";
import { resolveCalendarZone } from "#src/data/icalendar/calendar-zone.ts";
import type { ResolutionZone } from "#src/data/icalendar/resolve-floating.ts";
import type { IrComponent, IrDocument } from "#src/data/ir.ts";
import { DatabaseClient } from "#src/db/client.ts";
import { withTransaction } from "#src/db/transaction.ts";
import { CollectionId, EntityId, type PrincipalId } from "#src/domain/ids.ts";
import { traced } from "#src/observability/traced.ts";
import { cancelInstances, mergeOrganizerUpdate } from "./attendee-merge.ts";
import type { SchedulingDeps } from "./deps.ts";
import { patchPartstatOf, stripMethod } from "./itip-build.ts";
import {
	extractOrganizerCalAddress,
	getMethod,
	replyComponents,
} from "./itip-extract.ts";
import { persistItipToCollection, updateExistingSor } from "./persist.ts";
import { actingCalAddress } from "./principal-role.ts";
import { applyReply } from "./reply-apply.ts";
import { isNewerReply } from "./reply-order.ts";
import { isPartstatOnlyChange } from "./sor-patch.ts";
import type { ReplyComponent, ReplyStateKey } from "./types.ts";

/**
 * REQUEST (RFC 6638 §4.1): update the recipient's copy with the same UID, or
 * place a new one in their schedule-default-calendar.
 */
const autoApplyRequest = traced("SchedulingService.autoApplyRequest")(
	function* (
		deps: SchedulingDeps,
		recipientPrincipalId: PrincipalId,
		requestDoc: IrDocument,
		uid: string,
	) {
		const calendarDoc = stripMethod(requestDoc);
		const recipient = Option.getOrElse(
			yield* actingCalAddress(deps, recipientPrincipalId),
			() => "",
		);
		const sorOpt = yield* deps.repo.findSorByUid(recipientPrincipalId, uid);
		if (Option.isSome(sorOpt)) {
			const prevTreeOpt = yield* deps.componentRepo.loadTree(
				EntityId(sorOpt.value.instance.entityId),
				"icalendar",
			);
			const merged = Option.match(prevTreeOpt, {
				onNone: () => calendarDoc.root,
				onSome: (prev) =>
					mergeOrganizerUpdate(prev, calendarDoc.root, recipient),
			});
			// RFC 6638 §3.2.10 Attendee rule 2: a participation-only update keeps the Schedule-Tag
			const partstatOnly =
				Option.isSome(prevTreeOpt) &&
				isPartstatOnlyChange(prevTreeOpt.value, merged);
			yield* updateExistingSor(
				deps,
				sorOpt.value.instance,
				merged,
				partstatOnly ? undefined : crypto.randomUUID(),
			);
			return;
		}
		// New message: the recipient's participation starts at NEEDS-ACTION (RFC 6638 §3.4.2)
		const defaultCalOpt =
			yield* deps.repo.findDefaultCalendar(recipientPrincipalId);
		if (Option.isSome(defaultCalOpt)) {
			yield* persistItipToCollection(deps, {
				collectionId: CollectionId(defaultCalOpt.value.id),
				itipDoc: patchPartstatOf(calendarDoc, recipient, "NEEDS-ACTION"),
				uid,
				scheduleTag: crypto.randomUUID(),
			});
		}
	},
);

/** The organizer's object a REPLY is being applied to */
interface ReplyTarget {
	readonly deps: SchedulingDeps;
	readonly entityId: EntityId;
	readonly zone: ResolutionZone;
}

/** `root` with one reply component applied, unchanged when it is stale or answers nothing on the organizer's copy */
const applyIfNewer = traced("SchedulingService.applyIfNewer")(function* (
	target: ReplyTarget,
	root: IrComponent,
	rc: ReplyComponent,
) {
	const key: ReplyStateKey = {
		entityId: target.entityId,
		attendee: rc.attendee,
		recurrenceKey: rc.recurrenceId,
	};
	const context = {
		attendee: rc.attendee,
		recurrenceId: Option.getOrUndefined(rc.recurrenceId),
	};
	const last = yield* target.deps.repo.findReplyState(key);
	if (!isNewerReply(last, rc.stamp)) {
		yield* Effect.logDebug("scheduling.autoApplyReply: stale reply", context);
		return root;
	}
	const next = applyReply(root, rc, target.zone);
	if (Option.isNone(next)) {
		yield* Effect.logDebug(
			"scheduling.autoApplyReply: nothing to answer",
			context,
		);
		return root;
	}
	yield* target.deps.repo.saveReplyState(key, rc.stamp);
	return next.value;
});

/**
 * REPLY (RFC 6638 §4.2): update the Organizer's SOR with each answer the reply
 * carries, per instance and in SEQUENCE/DTSTAMP order (RFC 5546 §2.1.5). The
 * Schedule-Tag MUST stay stable (§3.2.10 organizer rule 1).
 */
const autoApplyReply = traced("SchedulingService.autoApplyReply")(function* (
	deps: SchedulingDeps,
	organizerPrincipalId: PrincipalId,
	replyDoc: IrDocument,
	uid: string,
) {
	const sorOpt = yield* deps.repo.findSorByUid(organizerPrincipalId, uid);
	if (Option.isNone(sorOpt)) {
		// RFC 6638 §4.2: no matching SOR — ignore the reply (inbox copy kept).
		yield* Effect.logDebug("scheduling.autoApplyReply: no organizer SOR", {
			uid,
		});
		return;
	}
	const { instance, collection } = sorOpt.value;
	const target: ReplyTarget = {
		deps,
		entityId: EntityId(instance.entityId),
		zone: resolveCalendarZone({ collectionTzid: collection.timezoneTzid }),
	};
	yield* withTransaction(
		Effect.gen(function* () {
			yield* deps.repo.lockSchedulingObject(target.entityId);
			const treeOpt = yield* deps.componentRepo.loadTree(
				target.entityId,
				"icalendar",
			);
			if (Option.isNone(treeOpt)) {
				return;
			}
			let root = treeOpt.value;
			for (const rc of replyComponents(replyDoc)) {
				root = yield* applyIfNewer(target, root, rc);
			}
			if (root !== treeOpt.value) {
				// No scheduleTag argument → the Schedule-Tag is preserved.
				yield* updateExistingSor(deps, instance, root);
			}
		}),
	).pipe(Effect.provideService(DatabaseClient, deps.db));
});

/**
 * CANCEL (RFC 6638 §4.1): mark the recipient's copy cancelled, or only the
 * occurrences the CANCEL names. A cancellation is consequential, so the
 * Schedule-Tag changes.
 */
const autoApplyCancel = traced("SchedulingService.autoApplyCancel")(function* (
	deps: SchedulingDeps,
	recipientPrincipalId: PrincipalId,
	cancelDoc: IrDocument,
	uid: string,
) {
	const sorOpt = yield* deps.repo.findSorByUid(recipientPrincipalId, uid);
	if (Option.isNone(sorOpt)) {
		return;
	}
	const treeOpt = yield* deps.componentRepo.loadTree(
		EntityId(sorOpt.value.instance.entityId),
		"icalendar",
	);
	if (Option.isNone(treeOpt)) {
		return;
	}
	const zone = resolveCalendarZone({
		collectionTzid: sorOpt.value.collection.timezoneTzid,
	});
	yield* updateExistingSor(
		deps,
		sorOpt.value.instance,
		cancelInstances(treeOpt.value, cancelDoc.root, zone),
		crypto.randomUUID(),
	);
});

/**
 * Automatically process a delivered message onto the recipient's calendars
 * (RFC 6638 §4). Best-effort: a failure here must not undo the Inbox delivery,
 * so every path is wrapped in Effect.ignore. The placed/updated copies are real
 * scheduling object resources (METHOD stripped, Schedule-Tag assigned), so
 * clients can read the tag back (RFC 6638 §3.2.10, §8.2).
 */
const autoApply = traced("SchedulingService.autoApply")(function* (
	deps: SchedulingDeps,
	recipientPrincipalId: PrincipalId,
	itipDoc: IrDocument,
	uid: string,
) {
	const method = getMethod(itipDoc);
	if (method === "REQUEST") {
		yield* Effect.ignore(
			autoApplyRequest(deps, recipientPrincipalId, itipDoc, uid),
		);
		return;
	}
	if (method === "REPLY") {
		yield* Effect.ignore(
			autoApplyReply(deps, recipientPrincipalId, itipDoc, uid),
		);
		return;
	}
	if (method === "CANCEL") {
		yield* Effect.ignore(
			autoApplyCancel(deps, recipientPrincipalId, itipDoc, uid),
		);
	}
});

/** What became of a message handed to a recipient's Inbox */
export type InboxDelivery = "delivered" | "no-inbox" | "refused";

/**
 * Whether a REQUEST or CANCEL comes from the organizer of the recipient's
 * existing copy of that UID. A message from anyone else would let them
 * rewrite or cancel an event they do not organize, so it is refused; a UID
 * the recipient has no copy of, and every other method, passes.
 */
const fromCurrentOrganizer = traced("SchedulingService.fromCurrentOrganizer")(
	function* (
		deps: SchedulingDeps,
		recipientPrincipalId: PrincipalId,
		itipDoc: IrDocument,
		uid: string,
	) {
		const method = getMethod(itipDoc);
		if (method !== "REQUEST" && method !== "CANCEL") {
			return true;
		}
		const sorOpt = yield* deps.repo.findSorByUid(recipientPrincipalId, uid);
		if (Option.isNone(sorOpt)) {
			return true;
		}
		const stored = yield* deps.componentRepo.loadTree(
			EntityId(sorOpt.value.instance.entityId),
			"icalendar",
		);
		const storedOrganizer = Option.flatMap(stored, (root) =>
			Option.fromNullishOr(
				extractOrganizerCalAddress({ kind: "icalendar", root }),
			),
		);
		const incoming = extractOrganizerCalAddress(itipDoc);
		return Option.match(storedOrganizer, {
			onNone: () => true,
			onSome: (o) => o.toLowerCase() === incoming?.toLowerCase(),
		});
	},
);

/** Deliver an iTIP doc to a principal's inbox, then auto-process it */
export const deliverToInbox = traced("SchedulingService.deliverToInbox")(
	function* (
		deps: SchedulingDeps,
		recipientPrincipalId: PrincipalId,
		itipDoc: IrDocument,
		uid: string,
	) {
		const inboxOpt = yield* deps.repo.findInbox(recipientPrincipalId);
		if (Option.isNone(inboxOpt)) {
			yield* Effect.logWarning("scheduling.deliverToInbox: no inbox found", {
				recipientPrincipalId,
			});
			return "no-inbox" satisfies InboxDelivery;
		}
		if (
			!(yield* fromCurrentOrganizer(deps, recipientPrincipalId, itipDoc, uid))
		) {
			yield* Effect.logWarning(
				"scheduling.deliverToInbox: not from the event's organizer",
				{ recipientPrincipalId, uid },
			);
			return "refused" satisfies InboxDelivery;
		}
		const inboxId = CollectionId(inboxOpt.value.id);

		// Check schedule-deliver-invite privilege (best-effort — don't block)
		yield* Effect.ignore(
			deps.aclSvc.check(
				recipientPrincipalId,
				inboxId,
				"collection",
				"CALDAV:schedule-deliver-invite",
			),
		);

		// The Inbox copy is the iTIP message itself — it keeps its METHOD as the
		// indicator that a scheduling operation occurred (RFC 6638 §4).
		yield* persistItipToCollection(deps, {
			collectionId: inboxId,
			itipDoc,
			uid,
		});
		yield* autoApply(deps, recipientPrincipalId, itipDoc, uid);
		return "delivered" satisfies InboxDelivery;
	},
);
