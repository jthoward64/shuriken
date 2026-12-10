// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect } from "effect";
import {
	type DatabaseError,
	type DavError,
	InternalError,
} from "#src/domain/errors.ts";
import type { CollectionId, InstanceId } from "#src/domain/ids.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { requireAuthenticated } from "#src/http/ui/helpers/auth-guard.ts";
import { isHtmxRequest } from "#src/http/ui/helpers/htmx.ts";
import {
	eventWhenFromInputs,
	recurrenceBoundsFromInputs,
} from "#src/http/ui/helpers/when-inputs.ts";
import { CalEditService } from "#src/services/cal-edit/service.ts";
import type { EventFormData } from "#src/services/cal-edit/types.ts";
import { emptyEventForm } from "#src/services/cal-edit/types.ts";
import { InstanceService } from "#src/services/instance/index.ts";

const LIST_SEPARATOR = /[\n,]/u;

// ---------------------------------------------------------------------------
// Shared form parser for both create and update — event payload is small
// enough to inline here rather than a separate helper module.
// ---------------------------------------------------------------------------

interface FormLike {
	get: (key: string) => unknown;
}

const single = (form: FormLike, key: string) =>
	(form.get(key)?.toString() ?? "").trim();

const parseEventForm = (form: FormLike): EventFormData => {
	const allDay = form.get("allDay") === "on" || form.get("allDay") === "true";
	const when = eventWhenFromInputs(allDay, {
		start: single(form, "start"),
		end: single(form, "end"),
		startDate: single(form, "startDate"),
		endDate: single(form, "endDate"),
	});
	const bounds = recurrenceBoundsFromInputs({
		ends: single(form, "recurrenceEnds"),
		count: single(form, "recurrenceCount"),
		until: single(form, "recurrenceUntil"),
	});
	return {
		...emptyEventForm,
		summary: single(form, "summary"),
		description: single(form, "description"),
		location: single(form, "location"),
		categoriesCsv: single(form, "categoriesCsv"),
		allDay,
		start: when.start,
		end: when.end,
		recurrenceFreq: single(
			form,
			"recurrenceFreq",
		) as EventFormData["recurrenceFreq"],
		recurrenceCount: bounds.recurrenceCount,
		recurrenceUntil: bounds.recurrenceUntil,
		attendees: single(form, "attendeesCsv")
			.split(LIST_SEPARATOR)
			.map((s) => s.trim())
			.filter((s) => s !== ""),
		organizer: single(form, "organizer"),
	};
};

const respondAfterWrite = (
	ctx: HttpRequestContext,
	collectionId: string,
): Response => {
	// HTMX = a popover submit: don't navigate. Emit the refresh trigger the
	// calendar script listens for — it closes the popover and refetches events
	// (or reloads if the interactive calendar isn't loaded). The forms use
	// hx-swap="none", so the empty body is never swapped in.
	if (isHtmxRequest(ctx.headers)) {
		return new Response(null, {
			status: 200,
			headers: { "HX-Trigger": "shuriken:calendar-refresh" },
		});
	}
	// No-JS: full navigation back to the calendar (the POST redirects, so the
	// page reloads with the change applied).
	return new Response(null, {
		status: 303,
		headers: { Location: `/ui/calendar?collection=${collectionId}` },
	});
};

// ---------------------------------------------------------------------------
// POST /ui/api/calendar/:collectionId/events/create
// ---------------------------------------------------------------------------

export const eventCreateHandler = (
	req: Request,
	ctx: HttpRequestContext,
	collectionId: CollectionId,
): Effect.Effect<
	Response,
	DavError | DatabaseError | InternalError,
	CalEditService
> =>
	Effect.gen(function* () {
		const principal = yield* requireAuthenticated(ctx.auth);
		const form = yield* Effect.tryPromise({
			try: () => req.formData(),
			catch: (e) => new InternalError({ cause: e }),
		});
		const calEdit = yield* CalEditService;
		yield* calEdit.create(
			principal.principalId,
			collectionId,
			parseEventForm(form),
		);
		return respondAfterWrite(ctx, collectionId);
	});

// ---------------------------------------------------------------------------
// POST /ui/api/calendar/events/:instanceId/update
// ---------------------------------------------------------------------------

export const eventUpdateHandler = (
	req: Request,
	ctx: HttpRequestContext,
	instanceId: InstanceId,
): Effect.Effect<
	Response,
	DavError | DatabaseError | InternalError,
	CalEditService | InstanceService
> =>
	Effect.gen(function* () {
		const principal = yield* requireAuthenticated(ctx.auth);
		const existing = yield* (yield* InstanceService).findById(instanceId);
		const form = yield* Effect.tryPromise({
			try: () => req.formData(),
			catch: (e) => new InternalError({ cause: e }),
		});
		const calEdit = yield* CalEditService;
		yield* calEdit.update(
			principal.principalId,
			instanceId,
			parseEventForm(form),
		);
		return respondAfterWrite(ctx, existing.collectionId);
	});

// ---------------------------------------------------------------------------
// POST /ui/api/calendar/events/:instanceId/delete
// ---------------------------------------------------------------------------

export const eventDeleteHandler = (
	_req: Request,
	ctx: HttpRequestContext,
	instanceId: InstanceId,
): Effect.Effect<
	Response,
	DavError | DatabaseError | InternalError,
	CalEditService | InstanceService
> =>
	Effect.gen(function* () {
		const principal = yield* requireAuthenticated(ctx.auth);
		const existing = yield* (yield* InstanceService).findById(instanceId);
		const calEdit = yield* CalEditService;
		yield* calEdit.delete(principal.principalId, instanceId);
		return respondAfterWrite(ctx, existing.collectionId);
	});
