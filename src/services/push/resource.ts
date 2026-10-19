// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// Push resources and what each of them supports.
//
// A push-capable resource is addressed by the pair (resource type, resource
// id) everywhere it is persisted - subscription identity, outbox key, topic
// input - while this module's `PushResource` union is the richer in-memory
// form the DAV edge works with, because deciding what a resource supports
// needs the collection's type as well as its id.
//
// The capability table is the single source for both the `supported-triggers`
// property and the section 3.1 downgrade rules, so the two can never disagree.
// ---------------------------------------------------------------------------

import { Option } from "effect";
import type { CollectionType } from "#src/db/drizzle/schema/dav.ts";
import {
	PUSH_DEPTH_INFINITY,
	type PushResourceType,
} from "#src/db/drizzle/schema/push.ts";
import type { CollectionId, PrincipalId, UuidString } from "#src/domain/ids.ts";
import type { CollectionNamespace } from "#src/domain/types/collection-namespace.ts";
import { COLLECTION_TYPE_TO_NAMESPACE } from "#src/domain/types/collection-namespace.ts";

/** {DAV:}depth, with infinity carried as -1 so the value stays an integer */
export type PushDepth = 0 | 1 | typeof PUSH_DEPTH_INFINITY;

export type PushResource =
	| {
			readonly kind: "collection";
			readonly id: CollectionId;
			readonly collectionType: CollectionType;
	  }
	| {
			readonly kind: "home";
			readonly id: PrincipalId;
			readonly namespace: CollectionNamespace;
	  }
	| { readonly kind: "principal"; readonly id: PrincipalId };

export interface PushResourceRow {
	readonly resourceType: PushResourceType;
	readonly resourceId: UuidString;
}

const HOME_TYPE_BY_NAMESPACE = {
	cal: "home-cal",
	card: "home-card",
	inbox: "home-inbox",
	outbox: "home-outbox",
	col: "home-col",
} as const satisfies Record<CollectionNamespace, PushResourceType>;

/** The persisted address of a push resource */
export const toResourceRow = (resource: PushResource): PushResourceRow => {
	if (resource.kind === "collection") {
		return { resourceType: "collection", resourceId: resource.id };
	}
	if (resource.kind === "principal") {
		return { resourceType: "principal", resourceId: resource.id };
	}
	return {
		resourceType: HOME_TYPE_BY_NAMESPACE[resource.namespace],
		resourceId: resource.id,
	};
};

/** The home a collection is listed in, which its own changes also notify */
export const homeOfCollection = (
	ownerPrincipalId: PrincipalId,
	collectionType: CollectionType,
): PushResource => ({
	kind: "home",
	id: ownerPrincipalId,
	namespace: COLLECTION_TYPE_TO_NAMESPACE[collectionType],
});

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

export interface PushCapabilities {
	/** Deepest supported content-update depth, absent when unsupported */
	readonly contentDepth: Option.Option<PushDepth>;
	/** Deepest supported property-update depth, absent when unsupported */
	readonly propertyDepth: Option.Option<PushDepth>;
}

const CONTENT_ONLY: PushCapabilities = {
	contentDepth: Option.some(1),
	propertyDepth: Option.none(),
};

const CONTENT_AND_PROPERTY: PushCapabilities = {
	contentDepth: Option.some(1),
	propertyDepth: Option.some(0),
};

const PROPERTY_ONLY: PushCapabilities = {
	contentDepth: Option.none(),
	propertyDepth: Option.some(0),
};

/**
 * What a resource supports, following the SHOULD list in draft section 5.
 *
 * Calendars and address books support both triggers. Scheduling inbox and
 * outbox collections, and every collection home, support content updates only.
 * A principal supports property updates only - it has no members whose content
 * could change.
 *
 * Content updates are reported at depth 1 rather than infinity because a
 * calendar or address book here is flat: its only members are the object
 * resources, so depth 1 already covers everything depth infinity would.
 *
 * Note that a registration at content depth 0 is accepted but silent by
 * design: it asks about changes to the collection's own GET body, which these
 * collections do not have, and section 3.1.1 lets a server ignore that case.
 */
export const capabilitiesFor = (resource: PushResource): PushCapabilities => {
	if (resource.kind === "principal") {
		return PROPERTY_ONLY;
	}
	if (resource.kind === "home") {
		return CONTENT_ONLY;
	}
	return resource.collectionType === "calendar" ||
		resource.collectionType === "addressbook"
		? CONTENT_AND_PROPERTY
		: CONTENT_ONLY;
};

const DEPTH_RANK: Record<PushDepth, number> = {
	0: 0,
	1: 1,
	[PUSH_DEPTH_INFINITY]: 2,
};

/**
 * Section 3.1.1 and 3.1.2: a depth beyond what the resource supports is
 * downgraded rather than rejected, and a trigger the resource does not support
 * at all is dropped. Example 2 in section 3.1.3 is exactly the first case -
 * a request for infinity against a collection that supports 1 registers at 1.
 */
export const negotiateDepth = (
	requested: Option.Option<PushDepth>,
	supported: Option.Option<PushDepth>,
): Option.Option<PushDepth> =>
	Option.flatMap(requested, (want) =>
		Option.map(supported, (max) =>
			DEPTH_RANK[want] > DEPTH_RANK[max] ? max : want,
		),
	);
