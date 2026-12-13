// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import { badRequest, type DavError, notFound } from "#src/domain/errors.ts";
import {
	GroupId,
	isUuid,
	PrincipalId,
	PushSubscriptionId,
	UserId,
} from "#src/domain/ids.ts";
import {
	NAMESPACE_TO_COLLECTION_TYPE,
	parseCollectionNamespace,
} from "#src/domain/types/collection-namespace.ts";
import { type ResolvedDavPath, Slug } from "#src/domain/types/path.ts";
import { traced } from "#src/observability/traced.ts";
import { GroupRepository } from "#src/services/group/index.ts";
import { PrincipalRepository } from "#src/services/principal/index.ts";
import { UserRepository } from "#src/services/user/index.ts";

const TRAILING_SLASH = /\/$/u;

// RFC 3986 section 2.1: a "%" not followed by two hex digits makes the URI invalid
const decodeSegment = Option.liftThrowable(decodeURIComponent);

/** "push-subscriptions" plus the registration id, and nothing else */
const PUSH_SUBSCRIPTION_SEGMENTS = 2;

// ---------------------------------------------------------------------------
// DAV path resolution — slug/UUID segments to branded ids
//
// URL patterns handled:
//   /.well-known/caldav                          → wellknown
//   /.well-known/carddav                         → wellknown
//   /dav/                                        → root
//   /dav/principals/                             → principalCollection
//   /dav/principals/:slug                        → principal
//   /dav/principals/:slug/:ns/:collSlug          → collection
//   /dav/principals/:slug/:ns/:collSlug/:obj     → instance
//
// :ns is a CollectionNamespace segment ("cal", "card", "inbox", "outbox", "col")
// that scopes slugs per collection type, allowing the same slug to exist
// across different types under one principal.
//
// Lives apart from router.ts so the COPY/MOVE handlers can resolve their
// Destination header without importing the router that dispatches to them.
// ---------------------------------------------------------------------------

// Segment counts after stripping /dav (index 0 = "principals")
const SEGMENTS_PRINCIPAL = 2; // ["principals", ":slug"]
const SEGMENTS_NAMESPACE = 3; // ["principals", ":slug", ":ns"]
const SEGMENTS_COLLECTION = 4; // ["principals", ":slug", ":ns", ":collSlug"]

// Segment counts for /dav/groups/ tree (index 0 = "groups")
const SEGMENTS_GROUP = 2; // ["groups", ":slug"]
const SEGMENTS_GROUP_MEMBERS = 3; // ["groups", ":slug", "members"]

// ---------------------------------------------------------------------------
// /dav/groups/ tree
// ---------------------------------------------------------------------------

/** Resolve /dav/groups/:slug[/members[/:member]] */
const parseGroupPath = traced("dav.parsePath.group")(function* (
	segments: ReadonlyArray<string>,
	groupSeg: string,
	path: string,
) {
	yield* Effect.logTrace("dav.parsePath: resolving group segment", {
		segment: groupSeg,
	});
	const groupRepo = yield* GroupRepository;
	const groupOpt = yield* isUuid(groupSeg)
		? groupRepo.findById(GroupId(groupSeg))
		: groupRepo.findBySlug(Slug(groupSeg));
	if (Option.isNone(groupOpt)) {
		yield* Effect.logTrace("dav.parsePath: group not found, treating as new", {
			segment: groupSeg,
		});
		return {
			kind: "newGroup",
			slug: Slug(groupSeg),
		} satisfies ResolvedDavPath;
	}
	const groupRow = groupOpt.value;
	const principalId = PrincipalId(groupRow.principal.id);
	const groupId = GroupId(groupRow.group.id);

	if (segments.length === SEGMENTS_GROUP) {
		yield* Effect.logTrace("dav.parsePath: group resolved", { groupId });
		return {
			kind: "group",
			principalId,
			groupId,
			groupSeg,
		} satisfies ResolvedDavPath;
	}

	// /dav/groups/:slug/members/
	const seg2 = segments[2] ?? "";
	if (seg2 !== "members") {
		return yield* Effect.fail(notFound(`Unknown DAV path: ${path}`));
	}

	if (segments.length === SEGMENTS_GROUP_MEMBERS) {
		return {
			kind: "groupMembers",
			principalId,
			groupId,
			groupSeg,
		} satisfies ResolvedDavPath;
	}

	return yield* parseGroupMember(segments[3] ?? "", {
		principalId,
		groupId,
		groupSeg,
	});
});

/** The resolved group a member segment hangs off */
interface GroupContext {
	readonly principalId: ReturnType<typeof PrincipalId>;
	readonly groupId: ReturnType<typeof GroupId>;
	readonly groupSeg: string;
}

/** Resolve the member segment of /dav/groups/:slug/members/:member */
const parseGroupMember = traced("dav.parsePath.groupMember")(function* (
	memberSeg: string,
	group: GroupContext,
) {
	const userRepo = yield* UserRepository;
	const memberOpt = yield* isUuid(memberSeg)
		? userRepo.findById(UserId(memberSeg))
		: userRepo.findBySlug(Slug(memberSeg));
	if (Option.isNone(memberOpt)) {
		return {
			kind: "groupMemberNonExistent",
			principalId: group.principalId,
			groupId: group.groupId,
			groupSeg: group.groupSeg,
			slug: Slug(memberSeg),
		} satisfies ResolvedDavPath;
	}
	return {
		kind: "groupMember",
		principalId: group.principalId,
		groupId: group.groupId,
		memberUserId: UserId(memberOpt.value.user.id),
		groupSeg: group.groupSeg,
		memberSeg,
	} satisfies ResolvedDavPath;
});

/** Parse and resolve a DAV URL path, converting slugs/UUIDs to branded UUIDs.
 *
 * Each path segment is detected as either a UUID or a slug:
 * - UUID segments are resolved via `findById` and ownership is verified against
 *   the parent (collection must belong to the resolved principal; instance must
 *   belong to the resolved collection).
 * - Slug segments are resolved via `findBySlug` as before.
 * - Missing resources still yield `new-collection` / `new-instance` regardless
 *   of whether the segment looked like a UUID, so PUT/MKCOL to a UUID-style URL
 *   is handled correctly.
 */
/**
 * /dav/push-subscriptions/:id — a WebDAV-Push registration URL. The id is
 * always the subscription's UUID, because the server minted the URL itself and
 * handed it back in `Location`; there is no slug form to resolve, and nothing
 * below or beside it to address.
 */
const parsePushSubscriptionPath = (
	segments: ReadonlyArray<string>,
	path: string,
): Effect.Effect<ResolvedDavPath, DavError> => {
	const idSeg = segments[1] ?? "";
	return segments.length === PUSH_SUBSCRIPTION_SEGMENTS && isUuid(idSeg)
		? Effect.succeed({
				kind: "pushSubscription",
				subscriptionId: PushSubscriptionId(idSeg),
			} satisfies ResolvedDavPath)
		: Effect.fail(notFound(`Not a push registration URL: ${path}`));
};

export const parseDavPath = (
	url: URL,
): Effect.Effect<
	ResolvedDavPath,
	DavError | import("#src/domain/errors.ts").DatabaseError,
	// Narrow R to exactly the repos parseDavPath actually queries. Avoids
	// dragging DavServices' transitive requirements (e.g. mutation-only
	// services) into callers that just want path resolution.
	PrincipalRepository | UserRepository | GroupRepository
> => {
	const path = url.pathname.replace(TRAILING_SLASH, ""); // strip trailing slash

	if (path === "/.well-known/caldav") {
		return Effect.succeed({ kind: "wellknown", name: "caldav" });
	}
	if (path === "/.well-known/carddav") {
		return Effect.succeed({ kind: "wellknown", name: "carddav" });
	}

	// Strip /dav base prefix before parsing segments
	const davPrefix = "/dav";
	const davRelative = path.startsWith(davPrefix)
		? path.slice(davPrefix.length)
		: path;
	return Option.match(
		Option.all(davRelative.split("/").filter(Boolean).map(decodeSegment)),
		{
			onNone: () =>
				Effect.fail(badRequest(`Malformed percent-encoding in path: ${path}`)),
			onSome: (segments) => resolveSegments(segments, path),
		},
	);
};

/** Route percent-decoded segments, after the /dav prefix, to a resolved path */
const resolveSegments = (
	segments: ReadonlyArray<string>,
	path: string,
): Effect.Effect<
	ResolvedDavPath,
	DavError | import("#src/domain/errors.ts").DatabaseError,
	PrincipalRepository | UserRepository | GroupRepository
> => {
	// /dav/ or /dav — root DAV collection
	if (segments.length === 0) {
		return Effect.succeed({ kind: "root" } satisfies ResolvedDavPath);
	}

	if (segments[0] === "push-subscriptions") {
		return parsePushSubscriptionPath(segments, path);
	}

	// /dav/users/ tree
	if (segments[0] === "users") {
		if (segments.length === 1) {
			return Effect.succeed({
				kind: "userCollection",
			} satisfies ResolvedDavPath);
		}
		const userSeg = segments[1] ?? "";
		return Effect.gen(function* () {
			yield* Effect.logTrace("dav.parsePath: resolving user segment", {
				segment: userSeg,
			});
			const userRepo = yield* UserRepository;
			const userOpt = yield* isUuid(userSeg)
				? userRepo.findById(UserId(userSeg))
				: userRepo.findBySlug(Slug(userSeg));
			if (Option.isNone(userOpt)) {
				yield* Effect.logTrace(
					"dav.parsePath: user not found, treating as new",
					{
						segment: userSeg,
					},
				);
				return {
					kind: "newUser",
					slug: Slug(userSeg),
				} satisfies ResolvedDavPath;
			}
			const row = userOpt.value;
			yield* Effect.logTrace("dav.parsePath: user resolved", {
				userId: row.user.id,
			});
			return {
				kind: "user",
				principalId: PrincipalId(row.principal.id),
				userId: UserId(row.user.id),
				userSeg,
			} satisfies ResolvedDavPath;
		});
	}

	// /dav/groups/ tree
	if (segments[0] === "groups") {
		if (segments.length === 1) {
			return Effect.succeed({
				kind: "groupCollection",
			} satisfies ResolvedDavPath);
		}
		return parseGroupPath(segments, segments[1] ?? "", path);
	}

	if (segments[0] !== "principals") {
		return Effect.fail(notFound(`Unknown DAV path: ${path}`));
	}

	// /dav/principals/ — principal-collection listing
	if (segments.length === 1) {
		return Effect.succeed({
			kind: "principalCollection",
		} satisfies ResolvedDavPath);
	}

	return parsePrincipalPath(segments, segments[1] ?? "");
};

// ---------------------------------------------------------------------------
// /dav/principals/ tree
// ---------------------------------------------------------------------------

/** Resolve /dav/principals/:slug[/:ns[/:coll[/:instance]]] in one lookup */
const parsePrincipalPath = traced("dav.parsePath.principal")(function* (
	segments: ReadonlyArray<string>,
	principalSeg: string,
) {
	yield* Effect.logTrace("dav.parsePath: resolving principal path", {
		segment: principalSeg,
	});
	const namespaceSeg = segments[2] ?? "";
	const namespaceOpt = parseCollectionNamespace(namespaceSeg);
	const collectionSeg =
		segments.length > SEGMENTS_NAMESPACE
			? Option.some(segments[3] ?? "")
			: Option.none<string>();
	const instanceSeg =
		segments.length > SEGMENTS_COLLECTION
			? Option.some(segments[4] ?? "")
			: Option.none<string>();

	const principalRepo = yield* PrincipalRepository;
	const treeOpt = yield* principalRepo.resolveTree({
		principal: principalSeg,
		collection: Option.flatMap(collectionSeg, (segment) =>
			Option.map(namespaceOpt, (ns) => ({
				segment,
				collectionType: NAMESPACE_TO_COLLECTION_TYPE[ns],
			})),
		),
		instance: instanceSeg,
	});
	if (Option.isNone(treeOpt)) {
		yield* Effect.logDebug("dav.parsePath: unknown principal", {
			segment: principalSeg,
		});
		return {
			kind: "unknownPrincipal",
			principalSeg,
		} satisfies ResolvedDavPath;
	}
	const tree = treeOpt.value;
	const principalId = tree.principalId;

	if (segments.length === SEGMENTS_PRINCIPAL) {
		return {
			kind: "principal",
			principalId,
			principalSeg,
		} satisfies ResolvedDavPath;
	}

	// The namespace must be a known collection namespace
	if (Option.isNone(namespaceOpt)) {
		return yield* notFound(`Unknown collection namespace: ${namespaceSeg}`);
	}
	const namespace = namespaceOpt.value;

	// /dav/principals/:slug/:ns — the per-type home collection (calendar home,
	// addressbook home, …). RFC 4918 §5.2: this ancestor of the typed
	// collections beneath it MUST be an addressable collection.
	if (Option.isNone(collectionSeg)) {
		return {
			kind: "collectionHome",
			principalId,
			namespace,
			principalSeg,
		} satisfies ResolvedDavPath;
	}

	const collSeg = collectionSeg.value;
	if (Option.isNone(tree.collectionId)) {
		yield* Effect.logTrace(
			"dav.parsePath: collection not found, treating as new",
			{ segment: collSeg },
		);
		return {
			kind: "new-collection",
			principalId,
			namespace,
			slug: Slug(collSeg),
			principalSeg,
		} satisfies ResolvedDavPath;
	}
	const collectionId = tree.collectionId.value;

	if (Option.isNone(instanceSeg)) {
		return {
			kind: "collection",
			principalId,
			namespace,
			collectionId,
			principalSeg,
			collectionSeg: collSeg,
		} satisfies ResolvedDavPath;
	}

	const instSeg = instanceSeg.value;
	return Option.match(tree.instanceId, {
		onNone: () =>
			({
				kind: "new-instance",
				principalId,
				namespace,
				collectionId,
				slug: Slug(instSeg),
				principalSeg,
				collectionSeg: collSeg,
			}) satisfies ResolvedDavPath,
		onSome: (instanceId) =>
			({
				kind: "instance",
				principalId,
				namespace,
				collectionId,
				instanceId,
				principalSeg,
				collectionSeg: collSeg,
				instanceSeg: instSeg,
			}) satisfies ResolvedDavPath,
	});
});
