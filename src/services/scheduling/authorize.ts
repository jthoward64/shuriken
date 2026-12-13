// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Option } from "effect";
import type { IrDocument } from "#src/data/ir.ts";
import { forbidden } from "#src/domain/errors.ts";
import {
	type CollectionId,
	PrincipalId,
	CollectionId as toCollectionId,
} from "#src/domain/ids.ts";
import { traced } from "#src/observability/traced.ts";
import type { SchedulingDeps } from "./deps.ts";
import { extractOrganizerCalAddress, isSor } from "./itip-extract.ts";
import { determineRole } from "./principal-role.ts";

/** The principal scheduling acts as for objects in a collection: its owner (RFC 6638 §3.1, §11.2), else `fallback` when the collection is unknown */
export const schedulingPrincipalOf = traced(
	"SchedulingService.schedulingPrincipalOf",
)(function* (
	deps: SchedulingDeps,
	collectionId: CollectionId,
	fallback: PrincipalId,
) {
	const row = yield* deps.collectionRepo.findById(collectionId);
	return Option.match(row, {
		onNone: () => fallback,
		onSome: (c) => PrincipalId(c.ownerPrincipalId),
	});
});

/**
 * RFC 6638 §6.2, §11.2.2: someone other than a calendar's owner may write a
 * scheduling object there only with schedule-send-invite (owner organizes) or
 * schedule-send-reply (owner attends) on the owner's Outbox, since the
 * messages go out as the owner.
 */
export const authorizeScheduling = traced(
	"SchedulingService.authorizeScheduling",
)(function* (
	deps: SchedulingDeps,
	opts: {
		actingPrincipalId: PrincipalId;
		collectionId: CollectionId;
		doc: IrDocument;
		// The version being replaced or removed, when there is one
		previous: Option.Option<IrDocument>;
	},
) {
	const owner = yield* schedulingPrincipalOf(
		deps,
		opts.collectionId,
		opts.actingPrincipalId,
	);
	const organizer = Option.getOrUndefined(
		Option.flatMap(
			isSor(opts.doc)
				? Option.some(opts.doc)
				: Option.filter(opts.previous, isSor),
			(sor) => Option.fromNullishOr(extractOrganizerCalAddress(sor)),
		),
	);
	if (owner === opts.actingPrincipalId || organizer === undefined) {
		return;
	}
	const role = yield* determineRole(deps, owner, organizer);
	const outbox = yield* deps.repo.findOutbox(owner);
	if (Option.isNone(outbox)) {
		return yield* forbidden("DAV:need-privileges");
	}
	yield* deps.aclSvc.check(
		opts.actingPrincipalId,
		toCollectionId(outbox.value.id),
		"collection",
		role === "organizer"
			? "CALDAV:schedule-send-invite"
			: "CALDAV:schedule-send-reply",
	);
});
