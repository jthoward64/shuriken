// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option, Result } from "effect";
import type { AppConfigService } from "#src/config.ts";
import {
	type ConflictError,
	type DatabaseError,
	type DavError,
	InternalError,
} from "#src/domain/errors.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { sanitizeReturnTo } from "#src/http/ui/handlers/auth/helpers.ts";
import { requireAuthenticated } from "#src/http/ui/helpers/auth-guard.ts";
import {
	FormValidationError,
	parseSlug,
	validationErrorToContext,
} from "#src/http/ui/helpers/form.ts";
import { isHtmxRequest } from "#src/http/ui/helpers/htmx.ts";
import { FormErrors } from "#src/http/ui/view/components/form/form.tsx";
import { renderFragment } from "#src/http/ui/view/shell/render.tsx";

import type { CollectionService } from "#src/services/collection/index.ts";
import type { ExternalCalendarRepository } from "#src/services/external-calendar/repository.ts";
import { SubscriptionService } from "#src/services/external-calendar/subscription.ts";

// ---------------------------------------------------------------------------
// POST /ui/api/subscriptions/create
//
// Form fields:
//   url               required, http(s)
//   slug              required — collection slug for the subscription
//   displayName       optional — sets claim.displaynameOverride
//   color             optional — sets claim.colorOverride
//   syncIntervalS     required, parsed as int
// ---------------------------------------------------------------------------

// None on rejected values; the caller surfaces a 400 form-error response so the
// operator sees the validation message instead of a 500.
const parsePositiveInt = (value: string | undefined): Option.Option<number> => {
	const n = value ? Number.parseInt(value, 10) : Number.NaN;
	return Number.isFinite(n) && n > 0 ? Option.some(n) : Option.none();
};

export const subscriptionsCreateHandler = (
	req: Request,
	ctx: HttpRequestContext,
): Effect.Effect<
	Response,
	DavError | DatabaseError | InternalError | ConflictError,
	| AppConfigService
	| CollectionService
	| ExternalCalendarRepository
	| SubscriptionService
> =>
	Effect.gen(function* () {
		const principal = yield* requireAuthenticated(ctx.auth);
		const subs = yield* SubscriptionService;

		const form = yield* Effect.tryPromise({
			try: () => req.formData(),
			catch: (e) => new InternalError({ cause: e }),
		});

		const url = form.get("url")?.toString().trim() ?? "";
		const displayName = form.get("displayName")?.toString().trim() || undefined;
		const color = form.get("color")?.toString().trim() || undefined;

		const parseResult = yield* parseSlug(form.get("slug")?.toString()).pipe(
			Effect.result,
		);
		if (Result.isFailure(parseResult)) {
			return yield* renderFragment(
				<FormErrors
					errors={validationErrorToContext(
						parseResult.failure as FormValidationError,
					)}
				/>,
			);
		}
		const slug = parseResult.success;

		const syncIntervalOpt = parsePositiveInt(
			form.get("syncIntervalS")?.toString(),
		);

		if (!url) {
			return yield* renderFragment(
				<FormErrors
					errors={validationErrorToContext(
						new FormValidationError({
							fields: new Map([["url", "URL is required"]]),
						}),
					)}
				/>,
			);
		}

		if (Option.isNone(syncIntervalOpt)) {
			return yield* renderFragment(
				<FormErrors
					errors={validationErrorToContext(
						new FormValidationError({
							fields: new Map([
								["syncIntervalS", "Sync interval must be a positive integer."],
							]),
						}),
					)}
				/>,
			);
		}

		yield* subs.subscribe({
			principalId: principal.principalId,
			url,
			slug,
			syncIntervalS: syncIntervalOpt.value,
			...(displayName !== undefined
				? { displaynameOverride: displayName }
				: {}),
			...(color !== undefined ? { colorOverride: color } : {}),
		});

		// Popover subscribe passes returnTo=/ui/calendar so it lands back on the
		// calendar (with the new subscription visible); default is the list page.
		const returnTo = sanitizeReturnTo(
			form.get("returnTo")?.toString() ?? null,
			"/ui/subscriptions",
		);
		if (isHtmxRequest(ctx.headers)) {
			return new Response(null, {
				status: 200,
				headers: { "HX-Redirect": returnTo },
			});
		}
		return new Response(null, {
			status: 303,
			headers: { Location: returnTo },
		});
	});
