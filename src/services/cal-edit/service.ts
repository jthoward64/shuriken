// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Effect } from "effect";
import { Context } from "effect";
import type {
	DatabaseError,
	DavError,
	InternalError,
} from "#src/domain/errors.ts";
import type {
	CollectionId,
	EntityId,
	InstanceId,
	PrincipalId,
} from "#src/domain/ids.ts";
import type { EventFormData } from "./types.ts";

// ---------------------------------------------------------------------------
// CalEditService — UI-side event create/update/delete.
//
// Owns UID generation and turning the event form into a VCALENDAR; storing it,
// authorization and scheduling are ObjectWriter's.
// ---------------------------------------------------------------------------

export interface CalEditResult {
	readonly entityId: EntityId;
	readonly instanceId: InstanceId;
	readonly slug: string;
	readonly uid: string;
}

export interface CalEditServiceShape {
	readonly create: (
		actingPrincipalId: PrincipalId,
		calendarId: CollectionId,
		form: EventFormData,
		/**
		 * Optional pre-supplied UID — when set, that value is used as the
		 * VEVENT UID + entity logical_uid so the caller can correlate later.
		 * Defaults to a freshly minted UID.
		 */
		uid?: string,
	) => Effect.Effect<CalEditResult, DatabaseError | DavError | InternalError>;
	readonly update: (
		actingPrincipalId: PrincipalId,
		instanceId: InstanceId,
		form: EventFormData,
	) => Effect.Effect<CalEditResult, DatabaseError | DavError | InternalError>;
	readonly delete: (
		actingPrincipalId: PrincipalId,
		instanceId: InstanceId,
	) => Effect.Effect<void, DatabaseError | DavError | InternalError>;
}

export class CalEditService extends Context.Service<
	CalEditService,
	CalEditServiceShape
>()("CalEditService") {}
