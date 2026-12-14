// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Array as Arr, Effect, Layer, Metric } from "effect";
import { needPrivileges } from "#src/domain/errors.ts";
import type { PrincipalId, UuidString } from "#src/domain/ids.ts";
import type { DavPrivilege } from "#src/domain/types/dav.ts";
import { aclChecksTotal } from "#src/observability/metrics.ts";
import { traced } from "#src/observability/traced.ts";
import { roleGrants } from "#src/services/role/policy.ts";
import { AclRepository, type AclRepositoryShape } from "./repository.ts";
import {
	type AclMemberBatch,
	type AclResourceId,
	AclService,
	type ResourceType,
} from "./service.ts";

// ---------------------------------------------------------------------------
// Privilege hierarchy (RFC 3744 §3 + CalDAV §6)
//
// expandContainers(p) returns p plus all aggregate privileges that contain p.
// When checking whether a principal has privilege P, we look for any ACE
// granting P or any aggregate that implies P.
// ---------------------------------------------------------------------------

const PRIVILEGE_CONTAINERS: Readonly<
	Partial<Record<DavPrivilege, ReadonlyArray<DavPrivilege>>>
> = {
	"DAV:write-properties": ["DAV:write", "DAV:all"],
	"DAV:write-content": ["DAV:write", "DAV:all"],
	"DAV:bind": ["DAV:write", "DAV:all"],
	"DAV:unbind": ["DAV:write", "DAV:all"],
	"DAV:write": ["DAV:all"],
	"DAV:read": ["DAV:all"],
	"DAV:unlock": ["DAV:all"],
	"DAV:read-acl": ["DAV:all"],
	"DAV:read-current-user-privilege-set": ["DAV:read", "DAV:all"],
	"DAV:write-acl": ["DAV:all"],
	"CALDAV:schedule-deliver-invite": ["CALDAV:schedule-deliver", "DAV:all"],
	"CALDAV:schedule-deliver-reply": ["CALDAV:schedule-deliver", "DAV:all"],
	"CALDAV:schedule-deliver": ["DAV:all"],
	// RFC 6638 §6.3: schedule-query-freebusy is a sub-privilege of schedule-deliver (inbox), not schedule-send
	"CALDAV:schedule-query-freebusy": ["CALDAV:schedule-deliver", "DAV:all"],
	"CALDAV:schedule-send-invite": ["CALDAV:schedule-send", "DAV:all"],
	"CALDAV:schedule-send-reply": ["CALDAV:schedule-send", "DAV:all"],
	"CALDAV:schedule-send-freebusy": ["CALDAV:schedule-send", "DAV:all"],
	"CALDAV:schedule-send": ["DAV:all"],
	// shuriken extension: anyone holding DAV:read (or DAV:all) already sees
	// the full calendar, so they trivially satisfy the narrower free-busy-only
	// privilege too.
	"CALDAV:read-free-busy": ["DAV:read", "DAV:all"],
};

// All privileges contained within each aggregate (for currentUserPrivileges expansion)
const PRIVILEGE_CONTAINED: Readonly<
	Partial<Record<DavPrivilege, ReadonlyArray<DavPrivilege>>>
> = {
	"DAV:read": ["DAV:read-current-user-privilege-set", "CALDAV:read-free-busy"],
	"DAV:write": [
		"DAV:write-properties",
		"DAV:write-content",
		"DAV:bind",
		"DAV:unbind",
	],
	"DAV:all": [
		"DAV:read",
		"DAV:write",
		"DAV:write-properties",
		"DAV:write-content",
		"DAV:bind",
		"DAV:unbind",
		"DAV:unlock",
		"DAV:read-acl",
		"DAV:read-current-user-privilege-set",
		"DAV:write-acl",
		"CALDAV:schedule-deliver",
		"CALDAV:schedule-deliver-invite",
		"CALDAV:schedule-deliver-reply",
		"CALDAV:schedule-query-freebusy",
		"CALDAV:schedule-send",
		"CALDAV:schedule-send-invite",
		"CALDAV:schedule-send-reply",
		"CALDAV:schedule-send-freebusy",
		"CALDAV:read-free-busy",
	],
	"CALDAV:schedule-deliver": [
		"CALDAV:schedule-deliver-invite",
		"CALDAV:schedule-deliver-reply",
		// RFC 6638 §6.3: schedule-query-freebusy is a sub-privilege of schedule-deliver (inbox)
		"CALDAV:schedule-query-freebusy",
	],
	"CALDAV:schedule-send": [
		"CALDAV:schedule-send-invite",
		"CALDAV:schedule-send-reply",
		"CALDAV:schedule-send-freebusy",
	],
};

/** Returns the privilege itself plus all aggregates that contain it. */
function expandContainers(p: DavPrivilege): ReadonlyArray<DavPrivilege> {
	return [p, ...(PRIVILEGE_CONTAINERS[p] ?? [])];
}

/** Returns all concrete privileges implied by a granted aggregate (or the privilege itself). */
function expandContained(p: DavPrivilege): ReadonlyArray<DavPrivilege> {
	return [p, ...(PRIVILEGE_CONTAINED[p] ?? [])];
}

/** Returns every privilege implied by the granted set, deduplicated. */
function expandAllContained(
	granted: Iterable<DavPrivilege>,
): Set<DavPrivilege> {
	const expanded = new Set<DavPrivilege>();
	for (const p of granted) {
		for (const contained of expandContained(p)) {
			expanded.add(contained);
		}
	}
	return expanded;
}

// ---------------------------------------------------------------------------
// Principal and ancestor-chain helpers
// ---------------------------------------------------------------------------

/** The principal itself plus every group it belongs to, for ACE matching. */
const resolvePrincipalIds = traced("AclService.resolvePrincipalIds")(function* (
	repo: AclRepositoryShape,
	principalId: PrincipalId,
) {
	const groupIds = yield* Effect.orElseSucceed(
		repo.getGroupPrincipalIds(principalId),
		(): ReadonlyArray<PrincipalId> => [],
	);
	return [principalId, ...groupIds] as ReadonlyArray<PrincipalId>;
});

/** The principal's grants on a resource and its ancestors, plus those its role holds everywhere */
const grantedTo = traced("AclService.grantedTo")(function* (
	repo: AclRepositoryShape,
	principalId: PrincipalId,
	resource: {
		readonly resourceId: AclResourceId;
		readonly resourceType: ResourceType;
	},
) {
	const { role, privileges } = yield* repo.getAccess(principalId, {
		resourceId: resource.resourceId as UuidString,
		resourceType: resource.resourceType,
	});
	return [...roleGrants(role), ...privileges];
});

/** Fails with DAV:need-privileges unless `granted` holds `privilege`, counting the outcome */
const requirePrivilege = traced("AclService.requirePrivilege")(function* (
	granted: ReadonlyArray<DavPrivilege>,
	privilege: DavPrivilege,
	principalId: PrincipalId,
	resourceId: AclResourceId,
) {
	const containers = expandContainers(privilege);
	if (!granted.some((p) => containers.includes(p))) {
		yield* Effect.logDebug("acl.check: denied", {
			principalId,
			resourceId,
			privilege,
		});
		yield* Metric.update(
			Metric.withAttributes(aclChecksTotal, { "acl.outcome": "denied" }),
			1,
		);
		return yield* Effect.fail(needPrivileges());
	}
	yield* Metric.update(
		Metric.withAttributes(aclChecksTotal, { "acl.outcome": "allowed" }),
		1,
	);
});

// Effective privileges for sibling members under a parent whose effective set
// is already known, with one batched direct-ACE query. A member's effective
// set = its direct ACEs ∪ the parent's effective set (which already includes
// the parent's own ancestors and role grants).
const memberPrivilegesUnder = traced("AclService.memberPrivilegesUnder")(
	function* (
		repo: AclRepositoryShape,
		principalId: PrincipalId,
		batch: AclMemberBatch,
		inheritedExpanded: ReadonlySet<DavPrivilege>,
	) {
		const { memberIds, memberType } = batch;
		const result = new Map<AclResourceId, ReadonlyArray<DavPrivilege>>();
		if (memberIds.length === 0) {
			return result as ReadonlyMap<AclResourceId, ReadonlyArray<DavPrivilege>>;
		}
		const principalIds = yield* resolvePrincipalIds(repo, principalId);

		const directRaw = yield* repo.batchGetGrantedPrivileges(
			principalIds,
			memberIds as ReadonlyArray<UuidString>,
			memberType,
		);

		// Members without direct grants share one array
		const inherited = Arr.fromIterable(new Set(inheritedExpanded));
		for (const memberId of memberIds) {
			const direct = directRaw.get(memberId as UuidString);
			result.set(
				memberId,
				direct === undefined || direct.length === 0
					? inherited
					: Arr.fromIterable(
							new Set([...inheritedExpanded, ...expandAllContained(direct)]),
						),
			);
		}
		return result as ReadonlyMap<AclResourceId, ReadonlyArray<DavPrivilege>>;
	},
);

const computeMemberPrivileges = traced("AclService.computeMemberPrivileges")(
	function* (
		repo: AclRepositoryShape,
		principalId: PrincipalId,
		batch: AclMemberBatch,
	) {
		if (batch.memberIds.length === 0) {
			return new Map() as ReadonlyMap<
				AclResourceId,
				ReadonlyArray<DavPrivilege>
			>;
		}
		const parentGranted = yield* grantedTo(repo, principalId, {
			resourceId: batch.parentId,
			resourceType: batch.parentType,
		});
		return yield* memberPrivilegesUnder(
			repo,
			principalId,
			batch,
			expandAllContained(parentGranted),
		);
	},
);

// ---------------------------------------------------------------------------
// AclServiceLive
// ---------------------------------------------------------------------------

export const AclServiceLive = Layer.effect(
	AclService,
	Effect.gen(function* () {
		const repo = yield* AclRepository;

		return {
			getAces: traced("AclService.getAces")(
				function* (resourceId, resourceType) {
					yield* Effect.annotateCurrentSpan({
						"acl.resource_id": resourceId,
						"acl.resource_type": resourceType,
					});
					yield* Effect.logTrace("acl.getAces", { resourceId, resourceType });
					const aces = yield* repo.getAces(resourceId, resourceType);
					yield* Effect.logTrace("acl.getAces result", { count: aces.length });
					return aces;
				},
			),

			setAces: traced("AclService.setAces")(
				function* (resourceId, resourceType, aces) {
					yield* Effect.annotateCurrentSpan({
						"acl.resource_id": resourceId,
						"acl.resource_type": resourceType,
					});
					yield* Effect.logTrace("acl.setAces", {
						resourceId,
						resourceType,
						count: aces.length,
					});
					yield* repo.setAces(resourceId, resourceType, aces);
					yield* Effect.logTrace("acl.setAces done");
				},
			),

			check: traced("AclService.check")(
				function* (principalId, resourceId, resourceType, privilege) {
					yield* Effect.annotateCurrentSpan({
						"acl.principal_id": principalId,
						"acl.resource_id": resourceId,
						"acl.resource_type": resourceType,
						"acl.privilege": privilege,
					});
					yield* Effect.logTrace("acl.check", {
						principalId,
						resourceId,
						resourceType,
						privilege,
					});
					const granted = yield* grantedTo(repo, principalId, {
						resourceId,
						resourceType,
					});
					yield* requirePrivilege(granted, privilege, principalId, resourceId);
					return Arr.fromIterable(expandAllContained(granted));
				},
			),

			currentUserPrivileges: traced("AclService.currentUserPrivileges")(
				function* (principalId, resourceId, resourceType) {
					yield* Effect.annotateCurrentSpan({
						"acl.principal_id": principalId,
						"acl.resource_id": resourceId,
						"acl.resource_type": resourceType,
					});
					yield* Effect.logTrace("acl.currentUserPrivileges", {
						principalId,
						resourceId,
						resourceType,
					});
					const granted = yield* grantedTo(repo, principalId, {
						resourceId,
						resourceType,
					});
					// Expand each granted privilege to all privileges it implies
					const result = Arr.fromIterable(expandAllContained(granted));
					yield* Effect.logTrace("acl.currentUserPrivileges result", {
						count: result.length,
					});
					return result;
				},
			),

			batchCurrentUserPrivileges: traced(
				"AclService.batchCurrentUserPrivileges",
			)(function* (principalId, resourceIds, resourceType) {
				yield* Effect.logTrace("acl.batchCurrentUserPrivileges", {
					principalId,
					resourceCount: resourceIds.length,
					resourceType,
				});
				const principalIds = yield* resolvePrincipalIds(repo, principalId);
				const [role, raw] = yield* Effect.all(
					[
						repo.getRoleForPrincipal(principalId),
						repo.batchGetGrantedPrivileges(
							principalIds,
							resourceIds as ReadonlyArray<UuidString>,
							resourceType,
						),
					],
					{ concurrency: "unbounded" },
				);
				const everywhere = roleGrants(role);
				const result = new Map<AclResourceId, ReadonlyArray<DavPrivilege>>();
				for (const id of resourceIds) {
					result.set(
						id,
						Arr.fromIterable(
							expandAllContained([
								...everywhere,
								...(raw.get(id as UuidString) ?? []),
							]),
						),
					);
				}
				return result;
			}),

			batchMemberPrivileges: traced("AclService.batchMemberPrivileges")(
				function* (principalId, batch) {
					yield* Effect.logTrace("acl.batchMemberPrivileges", {
						principalId,
						parentId: batch.parentId,
						parentType: batch.parentType,
						memberType: batch.memberType,
						memberCount: batch.memberIds.length,
					});
					return yield* computeMemberPrivileges(repo, principalId, batch);
				},
			),

			checkMembers: traced("AclService.checkMembers")(
				function* (principalId, batch, privilege) {
					const { parentId, parentType, memberIds, memberType } = batch;
					yield* Effect.logTrace("acl.checkMembers", {
						principalId,
						parentId,
						parentType,
						memberType,
						privilege,
						memberCount: memberIds.length,
					});
					const parentGranted = yield* grantedTo(repo, principalId, {
						resourceId: parentId,
						resourceType: parentType,
					});
					yield* requirePrivilege(
						parentGranted,
						privilege,
						principalId,
						parentId,
					);
					return yield* memberPrivilegesUnder(
						repo,
						principalId,
						batch,
						expandAllContained(parentGranted),
					);
				},
			),
		};
	}),
);
