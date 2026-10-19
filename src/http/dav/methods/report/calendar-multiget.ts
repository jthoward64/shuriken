// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// CALDAV:calendar-multiget REPORT — RFC 4791 §7.9
//
// Fetches specific calendar objects by href, applying optional calendar-data
// subsetting per the <C:calendar-data> element in the request body.
// ---------------------------------------------------------------------------

import { Effect, Option } from "effect";
import { resolveCalendarZone } from "#src/data/icalendar/calendar-zone.ts";
import { encodeICalendar } from "#src/data/icalendar/codec.ts";
import { redactDocumentToBusyOnly } from "#src/data/icalendar/visibility.ts";
import type { ClarkName, IrDocument } from "#src/data/ir.ts";
import type { DatabaseError, DavError } from "#src/domain/errors.ts";
import { methodNotAllowed, unauthorized } from "#src/domain/errors.ts";
import type { ResolvedDavPath } from "#src/domain/types/path.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { AclService } from "#src/services/acl/index.ts";
import { CollectionRepository } from "#src/services/collection/index.ts";
import type { ComponentRepository } from "#src/services/component/index.ts";
import type { InstanceService } from "#src/services/instance/index.ts";
import { IanaTimezoneService } from "#src/services/timezone/iana.ts";
import {
	parseCalendarDataSpec,
	stripKnownVtimezones,
	subsetIrDocument,
} from "./calendar-data.ts";
import { multigetHandler } from "./multiget.ts";
import { extractHrefs, extractPropNames } from "./parse.ts";

const CALDAV_NS = "urn:ietf:params:xml:ns:caldav";
const cn = (local: string): ClarkName => `{${CALDAV_NS}}${local}` as ClarkName;

const CALENDAR_DATA = cn("calendar-data");

export const calendarMultigetHandler = (
	path: ResolvedDavPath,
	ctx: HttpRequestContext,
	tree: unknown,
): Effect.Effect<
	Response,
	DavError | DatabaseError,
	| InstanceService
	| ComponentRepository
	| AclService
	| IanaTimezoneService
	| CollectionRepository
> =>
	Effect.gen(function* () {
		if (path.kind !== "collection") {
			return yield* methodNotAllowed(
				"CALDAV:calendar-multiget REPORT requires a collection URL",
			);
		}

		if (ctx.auth._tag !== "Authenticated") {
			return yield* unauthorized();
		}
		const actingPrincipalId = ctx.auth.principal.principalId;

		const acl = yield* AclService;
		yield* acl.check(
			actingPrincipalId,
			path.collectionId,
			"collection",
			"CALDAV:read-free-busy",
		);

		const hrefs = extractHrefs(tree);
		if (hrefs.length === 0) {
			// Diagnostic: a multiget with no resolvable hrefs returns an empty
			// multistatus, which silently yields no data on the client. Log the
			// parsed tree so an unexpected client href encoding can be identified.
			yield* Effect.logWarning(
				"dav.calendar-multiget: no hrefs extracted from request body",
				{ tree },
			);
		}
		const propNames = extractPropNames(tree);
		// <C:calendar-data> is nested inside <D:prop>, not at the top level
		const propEl =
			typeof tree === "object" && tree !== null
				? (tree as Record<string, unknown>)["{DAV:}prop"]
				: undefined;
		const dataTree =
			typeof propEl === "object" && propEl !== null
				? (propEl as Record<string, unknown>)[CALENDAR_DATA]
				: undefined;
		const spec = parseCalendarDataSpec(dataTree);

		// RFC 4791 7.3: multiget carries no timezone of its own, so floating and
		// DATE values are read in the collection's CALDAV:calendar-timezone
		const collRepo = yield* CollectionRepository;
		const collOpt = yield* collRepo.findById(path.collectionId);
		const zone = resolveCalendarZone({
			collectionTzid: Option.getOrUndefined(collOpt)?.timezoneTzid,
		});

		// RFC 7809 §3.1.3: resolve the VTIMEZONE stripping function once per request.
		const ianaSvc = yield* IanaTimezoneService;
		const stripTimezones =
			ctx.caldavTimezones === "F"
				? (doc: IrDocument) => stripKnownVtimezones(doc, ianaSvc.isKnownTzid)
				: (doc: IrDocument) => doc;

		return yield* multigetHandler({
			hrefs,
			collectionId: path.collectionId,
			actingPrincipalId,
			propNames,
			entityType: "icalendar",
			origin: ctx.url.origin,
			dataClarkName: CALENDAR_DATA,
			dataTree,
			serializeData: (doc: IrDocument, _tree: unknown, hasFullRead: boolean) =>
				encodeICalendar(
					stripTimezones(
						subsetIrDocument(
							hasFullRead ? doc : redactDocumentToBusyOnly(doc),
							spec,
							zone,
						),
					),
				),
		});
	});
