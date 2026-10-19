// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect } from "effect";
import type {
	DatabaseError,
	DavError,
	InternalError,
} from "#src/domain/errors.ts";
import type { CollectionId } from "#src/domain/ids.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { HTTP_OK } from "#src/http/status.ts";
import { requireAuthenticated } from "#src/http/ui/helpers/auth-guard.ts";
import { AclService } from "#src/services/acl/service.ts";
import { exportAddressBookToVcf } from "#src/services/card-edit/export-vcf.ts";
import type { ComponentRepository } from "#src/services/component/repository.ts";
import type { InstanceRepository } from "#src/services/instance/repository.ts";

// ---------------------------------------------------------------------------
// GET /ui/contacts/export.vcf?addressbook=<collectionId>
//
// Streams the address book's contents as a concatenated VCF stream.
// Requires DAV:read on the collection.
// ---------------------------------------------------------------------------

const sanitize = (raw: string): string =>
	raw.replace(/[^A-Za-z0-9._-]+/gu, "-").replace(/^-+|-+$/gu, "") || "contacts";

export const contactsExportHandler = (
	_req: Request,
	ctx: HttpRequestContext,
	collectionId: CollectionId,
	filenameHint: string,
): Effect.Effect<
	Response,
	DavError | DatabaseError | InternalError,
	AclService | ComponentRepository | InstanceRepository
> =>
	Effect.gen(function* () {
		const principal = yield* requireAuthenticated(ctx.auth);
		const acl = yield* AclService;
		yield* acl.check(
			principal.principalId,
			collectionId,
			"collection",
			"DAV:read",
		);
		const body = yield* exportAddressBookToVcf(collectionId);
		const bytes = new TextEncoder().encode(body);
		const filename = `${sanitize(filenameHint)}.vcf`;
		return new Response(bytes, {
			status: HTTP_OK,
			headers: {
				"Content-Type": "text/vcard; charset=utf-8",
				"Content-Length": String(bytes.byteLength),
				"Content-Disposition": `attachment; filename="${filename}"`,
			},
		});
	});
