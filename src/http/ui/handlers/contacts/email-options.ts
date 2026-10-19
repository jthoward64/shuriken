// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Effect } from "effect";
import type { DatabaseError, DavError } from "#src/domain/errors.ts";
import { CollectionId } from "#src/domain/ids.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { requireAuthenticated } from "#src/http/ui/helpers/auth-guard.ts";
import {
	type SearchPickerItem,
	searchPickerResponse,
} from "#src/http/ui/helpers/search-picker.ts";
import { listOwnedAndShared } from "#src/http/ui/helpers/shared-collections.ts";
import type { AclRepository } from "#src/services/acl/repository.ts";
import type { AclService } from "#src/services/acl/service.ts";
import type { DedupCardRow } from "#src/services/card-index/repository.ts";
import { CardIndexRepository } from "#src/services/card-index/repository.ts";
import type { CollectionRepository } from "#src/services/collection/repository.ts";
import type { PrincipalRepository } from "#src/services/principal/repository.ts";

const LIMIT = 20;

/** One option per contact email whose name or address contains `query` */
export const emailOptions = (
	cards: ReadonlyArray<DedupCardRow>,
	query: string,
): ReadonlyArray<SearchPickerItem> => {
	const q = query.trim().toLowerCase();
	const seen = new Set<string>();
	return cards.flatMap((card) =>
		card.emails.flatMap((email) => {
			const key = email.toLowerCase();
			const name = card.fn ?? "";
			const matches = key.includes(q) || name.toLowerCase().includes(q);
			if (q === "" || !matches || seen.has(key)) {
				return [];
			}
			seen.add(key);
			return [
				name === ""
					? { value: email, label: email }
					: { value: email, label: name, description: email },
			];
		}),
	);
};

// ---------------------------------------------------------------------------
// GET /ui/contacts/email-options?q=
//
// Attendee suggestions: email addresses of contacts in every address book the
// caller can read, matched on name or address. SearchPicker JSON contract.
// ---------------------------------------------------------------------------

export const contactsEmailOptionsHandler = (
	_req: Request,
	ctx: HttpRequestContext,
): Effect.Effect<
	Response,
	DavError | DatabaseError,
	| AclRepository
	| AclService
	| CardIndexRepository
	| CollectionRepository
	| PrincipalRepository
> =>
	Effect.gen(function* () {
		const principal = yield* requireAuthenticated(ctx.auth);
		const query = ctx.url.searchParams.get("q") ?? "";
		if (query.trim() === "") {
			return searchPickerResponse([]);
		}
		const books = yield* listOwnedAndShared(principal, "addressbook");
		const cardIndex = yield* CardIndexRepository;
		const cards = yield* cardIndex.listForDedup(
			books.filter((b) => b.hasFullRead).map((b) => CollectionId(b.row.id)),
		);
		const options = emailOptions(cards, query);
		return searchPickerResponse(
			options.slice(0, LIMIT),
			options.length > LIMIT,
		);
	});
