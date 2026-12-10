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
import type { TaskFormData } from "./types.ts";

// ---------------------------------------------------------------------------
// TaskEditService — UI-side wrapper around VTODO create/update/delete.
//
// Counterpart to CalEditService for tasks. Owns UID generation and turning the
// task form into a VCALENDAR; storing it, authorization and scheduling are
// ObjectWriter's.
// ---------------------------------------------------------------------------

export interface TaskEditResult {
	readonly entityId: EntityId;
	readonly instanceId: InstanceId;
	readonly slug: string;
	readonly uid: string;
}

export interface TaskEditServiceShape {
	readonly create: (
		actingPrincipalId: PrincipalId,
		calendarId: CollectionId,
		form: TaskFormData,
	) => Effect.Effect<TaskEditResult, DatabaseError | DavError | InternalError>;
	readonly update: (
		actingPrincipalId: PrincipalId,
		instanceId: InstanceId,
		form: TaskFormData,
	) => Effect.Effect<TaskEditResult, DatabaseError | DavError | InternalError>;
	readonly delete: (
		actingPrincipalId: PrincipalId,
		instanceId: InstanceId,
	) => Effect.Effect<void, DatabaseError | DavError | InternalError>;
}

export class TaskEditService extends Context.Service<
	TaskEditService,
	TaskEditServiceShape
>()("TaskEditService") {}
