// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Layer, Option, Redacted } from "effect";
import { AuthService } from "#src/auth/service.ts";
import { AppConfigService, type AppConfigType } from "#src/config.ts";
import { DatabaseClient, type DbClient } from "#src/db/client.ts";
import { AuthError, DatabaseError } from "#src/domain/errors.ts";
import type { PrincipalId, UserId } from "#src/domain/ids.ts";
import { Authenticated, type Unauthenticated } from "#src/domain/types/dav.ts";
import { ClientJsService } from "#src/http/ui/client/index.ts";
import { CssService } from "#src/http/ui/css/index.ts";
import { PageCacheServiceLive } from "#src/http/ui/page-cache/index.ts";
import {
	CollectionRepository as CollectionRepoTag,
	InstanceRepository,
	PrincipalRepository,
} from "#src/layers.ts";
import { FileService } from "#src/platform/file.ts";
import { AclService } from "#src/services/acl/index.ts";
import { AclRepository as AclRepoTag } from "#src/services/acl/repository.ts";
import { AppPasswordService } from "#src/services/app-password/service.ts";
import { BirthdayService } from "#src/services/birthday/service.ts";
import { BulkJobRepository } from "#src/services/bulk-job/index.ts";
import { CalEditService } from "#src/services/cal-edit/service.ts";
import { CalIndexRepository } from "#src/services/cal-index/index.ts";
import { CardEditService } from "#src/services/card-edit/service.ts";
import { CardIndexRepository } from "#src/services/card-index/index.ts";
import { CollectionService } from "#src/services/collection/index.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { ContactCleanupService } from "#src/services/contact-cleanup/service.ts";
import { ContactMergeService } from "#src/services/contact-merge/service.ts";
import { UserEmailCredentialRepository } from "#src/services/email-credential/repository.ts";
import { EmailCredentialService } from "#src/services/email-credential/service.ts";
import { EntityRepository } from "#src/services/entity/index.ts";
import { ExternalCalendarRepository } from "#src/services/external-calendar/repository.ts";
import { SubscriptionService } from "#src/services/external-calendar/subscription.ts";
import { GroupRepository, GroupService } from "#src/services/group/index.ts";
import { InstanceService } from "#src/services/instance/index.ts";
import { ObjectWriter } from "#src/services/object-writer/service.ts";
import { OidcService } from "#src/services/oidc/service.ts";
import { PrincipalService } from "#src/services/principal/service.ts";
import { ProvisioningService } from "#src/services/provisioning/service.ts";
import { PushRepository } from "#src/services/push/repository.ts";
import { DEFAULT_ROLE } from "#src/services/role/policy.ts";
import { SchedulingService } from "#src/services/scheduling/service.ts";
import { OidcLoginRepository } from "#src/services/session/oidc-login-repository.ts";
import { SessionService } from "#src/services/session/service.ts";
import { ShareLinkService } from "#src/services/share-link/service.ts";
import { TaskEditService } from "#src/services/task-edit/service.ts";
import { IanaTimezoneServiceLive } from "#src/services/timezone/iana.ts";
import { CalTimezoneRepository } from "#src/services/timezone/index.ts";
import { TombstoneRepository } from "#src/services/tombstone/index.ts";
import { TrashService } from "#src/services/trash/service.ts";
import { UserRepository, UserService } from "#src/services/user/index.ts";
import type { UserWithPrincipal } from "#src/services/user/repository.ts";
import { asDouble } from "#src/testing/doubles.ts";
import { TestPushServiceLayer } from "#src/testing/env/push.ts";
import { handleRequest } from "./router.ts";

// ---------------------------------------------------------------------------
// Mock client address
// ---------------------------------------------------------------------------

const mockClientAddress: string | undefined = "127.0.0.1";

// ---------------------------------------------------------------------------
// Stub factories
// ---------------------------------------------------------------------------

// Stub method body: reaching one means the test wired the wrong layer
const die = Effect.fn("router.test.stub")(function* () {
	return yield* Effect.die("stub");
});

const authLayer = (
	result: Effect.Effect<
		Authenticated | Unauthenticated,
		AuthError | DatabaseError
	>,
) =>
	Layer.succeed(AuthService, {
		authenticate: (_headers, _ip) => result,
	});

const authenticated = new Authenticated({
	principal: {
		principalId: "00000000-0000-4000-8000-000000000001" as PrincipalId,
		userId: "00000000-0000-4000-8000-000000000002" as UserId,
		displayName: Option.some("Test User"),
	},
});

// DatabaseClient double whose transaction hands the callback the same double
const noOpRouterDb: DbClient = asDouble({
	transaction: <A, E, R>(
		fn: (tx: DbClient) => Effect.Effect<A, E, R>,
	): Effect.Effect<A, E, R> => fn(noOpRouterDb),
});

// All-die stub layers for services that must be provided but won't be called.
// These stubs satisfy the type system; any actual call would crash the test fast.
const stubLayers = Layer.mergeAll(
	Layer.succeed(PrincipalRepository, {
		findById: die,
		findBySlug: die,
		findPrincipalById: die,
		findPrincipalByIds: die,
		findPrincipalBySlug: die,
		resolveTree: die,
		findByEmail: die,
		findUserByUserId: die,
		updateProperties: die,
		listAll: die,
		searchByDisplayName: die,
	}),
	Layer.succeed(CollectionRepoTag, {
		findById: die,
		findByIds: die,
		findDeletedById: die,
		findBySlug: die,
		listByOwner: die,
		listDeletedByOwner: die,
		listDeletedOlderThan: die,
		listByAutoManagedKind: die,
		listSharedWithPrincipals: die,
		insert: die,
		softDelete: die,
		restore: die,
		hardDelete: die,
		relocate: die,
		updateProperties: die,
		reorder: die,
	}),
	Layer.succeed(InstanceRepository, {
		findById: die,
		findDeletedById: die,
		findBySlug: die,
		findMembers: die,
		listByCollection: die,
		listDeletedByCollection: die,
		listDeletedOlderThan: die,
		listSharedWithPrincipals: die,
		findChangedSince: die,
		findByIds: die,
		insert: die,
		updateEtag: die,
		softDelete: die,
		restore: die,
		hardDelete: die,
		relocate: die,
		updateClientProperties: die,
	}),
	Layer.succeed(CollectionService, {
		findById: die,
		findBySlug: die,
		listByOwner: die,
		create: die,
		delete: die,
		hardDelete: die,
		updateProperties: die,
	}),
	Layer.succeed(InstanceService, {
		findById: die,
		findBySlug: die,
		findMembers: die,
		listByCollection: die,
		put: die,
		delete: die,
		hardDelete: die,
		updateClientProperties: die,
	}),
	Layer.succeed(AclService, {
		check: die,
		currentUserPrivileges: () => Effect.succeed([]),
		batchCurrentUserPrivileges: die,
		batchMemberPrivileges: die,
		batchCheckMembers: die,
		getAces: die,
		setAces: die,
	}),
	Layer.succeed(PrincipalService, {
		findById: die,
		findBySlug: die,
		findPrincipalById: die,
		findPrincipalByIds: die,
		findByEmail: die,
		updateProperties: die,
		searchByDisplayName: die,
		findByEmailExact: die,
	}),
	Layer.succeed(EntityRepository, {
		insert: die,
		findById: die,
		updateLogicalUid: die,
		softDelete: die,
		existsByUid: die,
		existsByUidForPrincipal: die,
		listActiveInstancesWithUid: die,
	}),
	Layer.succeed(ComponentRepository, {
		insertTree: die,
		loadTree: die,
		loadTreesByIds: die,
		deleteByEntity: die,
	}),
	Layer.succeed(CalTimezoneRepository, {
		findByTzid: die,
		upsert: die,
	}),
	Layer.succeed(TombstoneRepository, {
		findSinceRevision: die,
	}),
	Layer.succeed(CalIndexRepository, {
		findByTimeRange: die,
		findByComponentType: die,
		findOverlappingRange: die,
		indexRruleOccurrences: die,
	}),
	Layer.succeed(CardIndexRepository, {
		findByText: die,
		listForCollection: die,
		countForCollection: die,
		listForDedup: die,
		findByUids: die,
		listWithBday: die,
	}),
	Layer.succeed(UserRepository, {
		findById: die,
		findBySlug: die,
		findByEmail: die,
		list: die,
		softDelete: die,
		create: die,
		update: die,
		findCredential: die,
		listAuthSources: die,
		insertCredential: die,
		deleteCredential: die,
	}),
	Layer.succeed(GroupRepository, {
		findById: die,
		findBySlug: die,
		findByPrincipalId: die,
		list: die,
		listMembers: die,
		listByMember: die,
		listAutoAssignedGroupIds: die,
		softDelete: die,
		setMembers: die,
		create: die,
		update: die,
		addMember: die,
		removeMember: die,
		hasMember: die,
	}),
	Layer.succeed(UserService, {
		create: die,
		list: die,
		findById: () =>
			Effect.succeed({
				principal: { id: "00000000-0000-4000-8000-000000000003" },
				user: {},
			} as unknown as UserWithPrincipal),
		findBySlug: die,
		update: die,
		delete: die,
		addCredential: die,
		removeCredential: die,
		setCredential: die,
		listAuthSources: die,
	}),
	Layer.succeed(GroupService, {
		create: die,
		findById: die,
		findBySlug: die,
		findByPrincipalId: die,
		list: die,
		listMembers: die,
		listByMember: die,
		update: die,
		delete: die,
		setMembers: die,
		addMember: die,
		removeMember: die,
		syncOidcMembership: die,
	}),
	Layer.succeed(SchedulingService, {
		processAfterPut: die,
		validateSchedulingChange: die,
		reviseOrganizerChange: die,
		authorizeScheduling: die,
		processAfterDelete: die,
		processOutboxPost: die,
		deliverIncoming: die,
		drainOutbox: die,
	}),
	Layer.succeed(ObjectWriter, { put: die, remove: die }),
	IanaTimezoneServiceLive,
	Layer.succeed(DatabaseClient, noOpRouterDb),
	Layer.succeed(AppConfigService, {
		server: { port: 3000, host: "::" },
		ui: { assetRoot: Option.none() },
		metrics: { enabled: false, port: 9464 },
		database: { url: Redacted.make("postgres://localhost/test") },
		auth: {
			autoLogin: Option.none(),
			trustedProxies: "*",
			remoteUserHeader: Option.none<string>(),
			remoteUserAutoProvision: false,
			remoteUserEmailDomain: "remote-user.invalid",
			basicAuthEnabled: true,
			authRateLimitMaxAttempts: 10,
			authRateLimitWindowS: 60,
			adminEmail: Option.none(),
			adminPassword: Option.none(),
			adminSlug: Option.none(),
			authSettingsUrl: Option.none(),
			authSettingsLabel: Option.none(),
			oidcEnabled: false,
			oidcIssuer: Option.none(),
			oidcClientId: Option.none(),
			oidcClientSecret: Option.none(),
			oidcRedirectUri: Option.none(),
			oidcScopes: "openid profile email",
			oidcAutoProvision: true,
			oidcRequireEmailVerified: true,
			sessionTtlDays: 7,
			oidcGroupsClaim: Option.none(),
			oidcRoleMap: new Map<string, string>(),
		},
		sharing: { userSearchMode: "admin_only" },
		log: { level: undefined },
		recurrence: { rruleMaxOccurrences: 200_000, rruleTimeBudgetMs: 250 },
		externalCalendar: {
			schedulerTickS: 60,
			fetchConcurrency: 4,
			claimCap: 100,
			maxResponseBytes: 26_214_400,
			maxRedirects: 5,
		},
		birthday: { schedulerTickS: 600, concurrency: 4 },
		trash: { retentionDays: 30 },
		mail: {
			enabled: false,
			defaultFromAddress: "",
			defaultFromName: "",
			defaultHost: "",
			defaultPort: 587,
			defaultUsername: "",
			defaultPassword: Redacted.make(""),
			defaultSecurity: "starttls",
			credsKey: Redacted.make(""),
			lmtpEnabled: false,
			lmtpPort: 2400,
			lmtpHost: "127.0.0.1",
			lmtpMaxDataBytes: 26_214_400,
			lmtpMaxRecipients: 100,
			imipTrustedAuthservIds: [],
			profiles: [],
		},
		embed: {
			panesEnabled: false,
			calendarWidgetEnabled: false,
		},
		securityHeaders: {
			enabled: true,
			cspEnabled: true,
			frameAncestors: [],
			xContentTypeOptionsEnabled: true,
			referrerPolicyEnabled: true,
			hstsEnabled: true,
			permissionsPolicyEnabled: true,
		},
		nodeEnv: "test",
	} as unknown as AppConfigType),
	Layer.succeed(FileService, {
		readText: die,
		readBytes: die,
		exists: () => Effect.succeed(false),
		mimeType: () => undefined,
		glob: () => Effect.succeed([]),
	}),
	Layer.succeed(CssService, { css: "", etag: '"test"' }),
	Layer.succeed(ClientJsService, { assets: new Map() }),
	PageCacheServiceLive,
	Layer.succeed(ProvisioningService, {
		provisionUser: die,
		ensureAdminAces: die,
	}),
	Layer.succeed(ExternalCalendarRepository, {
		findById: die,
		findByUrl: die,
		upsertByUrl: die,
		softDelete: die,
		recordSyncResult: die,
		recomputeSyncInterval: die,
		findDue: die,
		findClaimById: die,
		findClaimByCollection: () => Effect.succeed(Option.none()),
		listClaimsForExternal: die,
		listClaimsWithExternalForPrincipal: die,
		countClaimsForExternal: die,
		insertClaim: die,
		updateClaim: die,
		deleteClaim: die,
		clearHttpCache: die,
	}),
	Layer.succeed(SubscriptionService, {
		subscribe: die,
		unsubscribe: die,
	}),
	TestPushServiceLayer,
	Layer.succeed(PushRepository, {
		findSubscriptionById: die,
		upsertSubscription: die,
		deleteSubscription: die,
		filterOwnedSubscriptions: die,
		deleteSubscriptions: die,
		listSubscriptionsForResource: die,
		listActiveSubscriptions: die,
		recordDeliverySuccess: die,
		recordDeliveryFailure: die,
		deleteExpired: die,
		deleteStaleFailing: die,
		claimOutbox: die,
		findServerKey: die(),
		ensureServerKey: die,
		rotateVapidKey: die,
	}),
	Layer.succeed(AclRepoTag, {
		getAces: die,
		setAces: die,
		grantAce: die,
		hasPrivilege: die,
		getGrantedPrivileges: die,
		getEffectivePrivileges: die,
		getGroupPrincipalIds: () => Effect.succeed([]),
		batchGetGrantedPrivileges: die,
		getResourceParent: die,
		getAccess: die,
		getRoleForPrincipal: () => Effect.succeed(DEFAULT_ROLE),
	}),
	Layer.succeed(CardEditService, {
		create: die,
		update: die,
		delete: die,
		removePhoto: die,
	}),
	Layer.succeed(ContactMergeService, {
		merge: die,
	}),
	Layer.succeed(ContactCleanupService, {
		scan: die,
		applyFix: die,
	}),
	Layer.succeed(CalEditService, {
		create: die,
		update: die,
		delete: die,
	}),
	Layer.succeed(BirthdayService, {
		regenerate: die,
	}),
	Layer.succeed(TaskEditService, {
		create: die,
		update: die,
		delete: die,
	}),
	Layer.succeed(EmailCredentialService, {
		resolveForUser: die,
		storeForUser: die,
		clearForUser: die,
	}),
	Layer.succeed(UserEmailCredentialRepository, {
		findByUserId: () => Effect.succeed(Option.none()),
		upsert: die,
		delete: die,
	}),
	Layer.succeed(ShareLinkService, {
		listForUser: () => Effect.succeed([]),
		getById: () => Effect.succeed(Option.none()),
		getActiveByToken: () => Effect.succeed(Option.none()),
		create: die,
		update: die,
		regenerateToken: die,
		setVisibility: die,
		addCalendar: die,
		removeCalendar: die,
		delete: die,
	}),
	Layer.succeed(TrashService, {
		listTrash: () => Effect.succeed({ collections: [], instances: [] }),
		restoreCollection: die,
		restoreInstance: die,
		purgeCollectionForever: die,
		purgeInstanceForever: die,
	}),
	Layer.succeed(BulkJobRepository, {
		create: die,
		findById: () => Effect.succeed(Option.none()),
		markRunning: die,
		updateProgress: die,
		complete: die,
		fail: die,
		clearBlob: die,
		listExpiredBlobs: die,
		failStaleRunning: die,
	}),
	Layer.succeed(AppPasswordService, {
		generate: die,
		list: () => Effect.succeed([]),
		revoke: () => Effect.void,
	}),
	Layer.succeed(OidcService, {
		beginLogin: die,
		completeLogin: die,
	}),
	Layer.succeed(OidcLoginRepository, {
		create: () => Effect.void,
		consume: () => Effect.succeed(Option.none()),
		deleteExpired: () => Effect.void,
	}),
	Layer.succeed(SessionService, {
		create: die,
		validate: () => Effect.succeed(Option.none()),
		revoke: () => Effect.void,
	}),
);

// Drives the real router for one request; auth defaults to a signed-in principal
const runWith = (
	request: Request,
	auth: Effect.Effect<
		Authenticated | Unauthenticated,
		AuthError | DatabaseError
	> = Effect.succeed(authenticated),
): Promise<Response> =>
	Effect.provide(
		handleRequest(request, mockClientAddress),
		Layer.merge(authLayer(auth), stubLayers),
	).pipe(Effect.runPromise);

const req = (method: string, path: string) =>
	new Request(`http://localhost${path}`, { method });

// ---------------------------------------------------------------------------
// Routing — non-DAV, non-UI paths
// ---------------------------------------------------------------------------

describe("handleRequest — routing", () => {
	it("returns 404 for unknown paths (not DAV, not UI)", async () => {
		const res = await runWith(req("GET", "/other"));
		expect(res.status).toBe(404);
	});

	it("returns 404 for /api (not DAV, not UI)", async () => {
		const res = await runWith(req("GET", "/api/something"));
		expect(res.status).toBe(404);
	});

	it("returns 200 for /healthz before auth runs", async () => {
		// The health endpoint must answer even when auth would fail — it is
		// handled ahead of authentication so container probes (no credentials)
		// always succeed.
		const res = await runWith(
			req("GET", "/healthz"),
			Effect.fail(new AuthError({ reason: "should not be reached" })),
		);
		expect(res.status).toBe(200);
	});

	it("routes / to UI (303 redirect to calendar)", async () => {
		const res = await runWith(req("GET", "/"));
		expect(res.status).toBe(303);
		expect(res.headers.get("Location")).toBe("/ui/calendar");
	});

	it("routes /ui to UI (303 redirect to calendar)", async () => {
		const res = await runWith(req("GET", "/ui"));
		expect(res.status).toBe(303);
		expect(res.headers.get("Location")).toBe("/ui/calendar");
	});

	it("routes /static/ prefix to UI (staticHandler placeholder → 404)", async () => {
		const res = await runWith(req("GET", "/static/app.js"));
		expect(res.status).toBe(404);
	});

	it("routes /ui/ sub-paths to UI router (→ 404 from uiRouter)", async () => {
		const res = await runWith(req("GET", "/ui/dashboard"));
		expect(res.status).toBe(404);
	});
});

// ---------------------------------------------------------------------------
// Error mapping — mapErrorToResponse
// ---------------------------------------------------------------------------

describe("handleRequest — mapErrorToResponse", () => {
	it("AuthError → 401 with WWW-Authenticate header", async () => {
		const res = await runWith(
			req("GET", "/other"),
			Effect.fail(new AuthError({ reason: "bad credentials" })),
		);
		expect(res.status).toBe(401);
		expect(res.headers.get("WWW-Authenticate")).toContain("Basic");
	});

	it("DatabaseError from auth → 500 Internal Server Error", async () => {
		const res = await runWith(
			req("GET", "/other"),
			Effect.fail(new DatabaseError({ cause: new Error("connection lost") })),
		);
		expect(res.status).toBe(500);
	});
});

// ---------------------------------------------------------------------------
// isDavPath edge cases
// ---------------------------------------------------------------------------

describe("isDavPath coverage", () => {
	it("exactly /dav is a DAV path (tries to route, stubs die → defect → 500)", async () => {
		// /dav with auth success → davRouter is called → needs real DAV services.
		// With stubs that die, this will result in a defect → 500.
		// The test confirms that /dav IS routed into the DAV handler (not 404).
		const res = await runWith(req("OPTIONS", "/dav"));
		// davRouter will try to parse the path and use services → stubs die → 500
		// OR davRouter returns a response before needing any service (unlikely)
		// Either way, status should NOT be 404 (which is the fallback for unknown paths)
		expect(res.status).not.toBe(404);
	});

	it("/.well-known/caldav is a DAV path (not a 404)", async () => {
		const res = await runWith(req("GET", "/.well-known/caldav"));
		expect(res.status).not.toBe(404);
	});

	it("/.well-known/carddav is a DAV path (not a 404)", async () => {
		const res = await runWith(req("GET", "/.well-known/carddav"));
		expect(res.status).not.toBe(404);
	});
});

// ---------------------------------------------------------------------------
// mapErrorToResponse — DavError without precondition
// ---------------------------------------------------------------------------

// We test this by triggering a DavError from a real DAV path handler.
// Since we're in a unit test with stubs, most DAV paths will die on first
// service call. The DavError-without-precondition path is covered separately
// by integration tests where the handler explicitly returns such errors.
//
// ConflictError, XmlParseError, InternalError, ConfigError cannot be easily
// triggered without a full DAV service stack — they are exercised by integration
// tests. These are documented here for tracking coverage intent:
//
//   ConflictError → 409 (duplicate slug/email)
//   XmlParseError → 400 (malformed XML body)
//   InternalError → 500
//   ConfigError   → 500
