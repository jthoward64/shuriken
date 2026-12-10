// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Effect, Option } from "effect";
import { Context } from "effect";
import type { IrDocument } from "#src/data/ir.ts";
import type { DatabaseError, DavError } from "#src/domain/errors.ts";
import type {
	CollectionId,
	EntityId,
	InstanceId,
	PrincipalId,
} from "#src/domain/ids.ts";
import type { Slug } from "#src/domain/types/path.ts";
import type { ETag } from "#src/domain/types/strings.ts";
import type { InstanceRow } from "#src/services/instance/repository.ts";

/** Where a put lands: a new member of a collection, or over an existing instance */
export type WriteTarget =
	| {
			readonly kind: "create";
			readonly collectionId: CollectionId;
			readonly slug: Slug;
	  }
	| { readonly kind: "replace"; readonly instance: InstanceRow };

export interface ObjectPut {
	readonly actingPrincipalId: PrincipalId;
	readonly target: WriteTarget;
	readonly doc: IrDocument;
	// No REPLY to the organizer for this write (RFC 6638 §8.1 Schedule-Reply: F)
	readonly suppressReply: boolean;
}

export interface ObjectPutResult {
	readonly created: boolean;
	readonly entityId: EntityId;
	readonly instanceId: InstanceId;
	readonly slug: Slug;
	readonly uid: string;
	// The stored ETag, absent when the server changed what was sent (RFC 4791 §5.3.4)
	readonly etag: Option.Option<ETag>;
	readonly scheduleTag: Option.Option<string>;
}

export interface ObjectRemove {
	readonly actingPrincipalId: PrincipalId;
	readonly instance: InstanceRow;
	readonly suppressReply: boolean;
}

/**
 * The one write path for calendar and address objects, shared by DAV and the
 * web UI. Callers parse their input to an `IrDocument` and keep transport
 * preconditions (If-Match and the like); everything from authorization to
 * implicit scheduling happens here.
 */
export interface ObjectWriterShape {
	readonly put: (
		input: ObjectPut,
	) => Effect.Effect<ObjectPutResult, DavError | DatabaseError>;
	// Moves the instance to the trash, after scheduling its CANCEL or REPLY
	readonly remove: (
		input: ObjectRemove,
	) => Effect.Effect<void, DavError | DatabaseError>;
}

export class ObjectWriter extends Context.Service<
	ObjectWriter,
	ObjectWriterShape
>()("ObjectWriter") {}
