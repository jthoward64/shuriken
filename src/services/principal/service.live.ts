// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer, Option } from "effect";
import { someOrNotFound } from "#src/domain/errors.ts";
import type { PrincipalId } from "#src/domain/ids.ts";
import type { Slug } from "#src/domain/types/path.ts";
import type { Email } from "#src/domain/types/strings.ts";
import { traced } from "#src/observability/traced.ts";
import {
	type PrincipalPropertyChanges,
	PrincipalRepository,
} from "./repository.ts";
import { PrincipalService } from "./service.ts";

// ---------------------------------------------------------------------------
// PrincipalService — live implementation
// ---------------------------------------------------------------------------

export const PrincipalServiceLive = Layer.effect(
	PrincipalService,
	Effect.gen(function* () {
		const repo = yield* PrincipalRepository;

		return {
			findPrincipalById: traced("PrincipalService.findPrincipalById")(
				function* (id: PrincipalId) {
					yield* Effect.annotateCurrentSpan({ "principal.id": id });
					yield* Effect.logTrace("principal.findPrincipalById", { id });
					return yield* repo
						.findPrincipalById(id)
						.pipe(Effect.flatMap(someOrNotFound(`Principal not found: ${id}`)));
				},
			),

			findPrincipalByIds: traced("PrincipalService.findPrincipalByIds")(
				function* (ids: ReadonlyArray<PrincipalId>) {
					yield* Effect.logTrace("principal.findPrincipalByIds", {
						count: ids.length,
					});
					return yield* repo.findPrincipalByIds(ids);
				},
			),

			findById: traced("PrincipalService.findById")(function* (
				id: PrincipalId,
			) {
				yield* Effect.annotateCurrentSpan({ "principal.id": id });
				yield* Effect.logTrace("principal.findById", { id });
				const result = yield* repo
					.findById(id)
					.pipe(Effect.flatMap(someOrNotFound(`Principal not found: ${id}`)));
				yield* Effect.logTrace("principal.findById result", {
					principalId: result.principal.id,
				});
				return result;
			}),

			findBySlug: traced("PrincipalService.findBySlug")(function* (slug: Slug) {
				yield* Effect.annotateCurrentSpan({ "principal.slug": slug });
				yield* Effect.logTrace("principal.findBySlug", { slug });
				const result = yield* repo
					.findBySlug(slug)
					.pipe(Effect.flatMap(someOrNotFound(`Principal not found: ${slug}`)));
				yield* Effect.logTrace("principal.findBySlug result", {
					principalId: result.principal.id,
				});
				return result;
			}),

			findByEmail: traced("PrincipalService.findByEmail")(function* (
				email: Email,
			) {
				yield* Effect.logTrace("principal.findByEmail");
				const result = yield* repo
					.findByEmail(email)
					.pipe(
						Effect.flatMap(
							someOrNotFound(`Principal not found for email: ${email}`),
						),
					);
				yield* Effect.logTrace("principal.findByEmail result", {
					principalId: result.principal.id,
				});
				return result;
			}),

			updateProperties: traced("PrincipalService.updateProperties")(function* (
				id: PrincipalId,
				changes: PrincipalPropertyChanges,
			) {
				yield* Effect.annotateCurrentSpan({ "principal.id": id });
				yield* Effect.logTrace("principal.updateProperties", { id });
				const result = yield* repo.updateProperties(id, changes);
				yield* Effect.logTrace("principal.updateProperties done", {
					principalId: result.id,
				});
				return result;
			}),

			searchByDisplayName: traced("PrincipalService.searchByDisplayName")(
				function* (query: string, limit: number) {
					yield* Effect.annotateCurrentSpan({
						"search.query_len": query.length,
					});
					yield* Effect.logTrace("principal.searchByDisplayName", { limit });
					return yield* repo.searchByDisplayName(query, limit);
				},
			),

			findByEmailExact: traced("PrincipalService.findByEmailExact")(function* (
				email: Email,
			) {
				yield* Effect.logTrace("principal.findByEmailExact");
				const result = yield* repo.findByEmail(email);
				if (Option.isSome(result)) {
					yield* Effect.logTrace("principal.findByEmailExact result", {
						principalId: result.value.principal.id,
					});
				}
				return result;
			}),
		};
	}),
);
