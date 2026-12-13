// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { Effect, Layer, Option, Redacted } from "effect";
import { AppConfigService, type AppConfigType } from "#src/config.ts";
import { DatabaseClient, type DbClient } from "#src/db/client.ts";
import type { PrincipalId, RequestId, UserId } from "#src/domain/ids.ts";
import { Authenticated } from "#src/domain/types/dav.ts";
import type { HttpRequestContext } from "#src/http/context.ts";
import { HTTP_NOT_FOUND, HTTP_SEE_OTHER } from "#src/http/status.ts";
import { ClientJsService } from "#src/http/ui/client/index.ts";
import { CssService } from "#src/http/ui/css/index.ts";
import { PageCacheServiceLive } from "#src/http/ui/page-cache/index.ts";
import { FileService } from "#src/platform/file.ts";
import { AclService } from "#src/services/acl/index.ts";
import { AclRepository } from "#src/services/acl/repository.ts";
import { AppPasswordService } from "#src/services/app-password/service.ts";
import { BirthdayService } from "#src/services/birthday/service.ts";
import { BulkJobRepository } from "#src/services/bulk-job/index.ts";
import { CalEditService } from "#src/services/cal-edit/service.ts";
import { CalIndexRepository } from "#src/services/cal-index/repository.ts";
import { CardEditService } from "#src/services/card-edit/service.ts";
import { CardIndexRepository } from "#src/services/card-index/repository.ts";
import { CollectionService } from "#src/services/collection/index.ts";
import { CollectionRepository as CollectionRepoTag } from "#src/services/collection/repository.ts";
import { ComponentRepository } from "#src/services/component/index.ts";
import { ContactCleanupService } from "#src/services/contact-cleanup/service.ts";
import { ContactMergeService } from "#src/services/contact-merge/service.ts";
import { UserEmailCredentialRepository } from "#src/services/email-credential/repository.ts";
import { EmailCredentialService } from "#src/services/email-credential/service.ts";
import { EntityRepository } from "#src/services/entity/index.ts";
import { ExternalCalendarRepository } from "#src/services/external-calendar/repository.ts";
import { SubscriptionService } from "#src/services/external-calendar/subscription.ts";
import { GroupService } from "#src/services/group/index.ts";
import { InstanceService } from "#src/services/instance/index.ts";
import { InstanceRepository as InstanceRepoTag } from "#src/services/instance/repository.ts";
import { OidcService } from "#src/services/oidc/service.ts";
import { PrincipalService } from "#src/services/principal/index.ts";
import { PrincipalRepository } from "#src/services/principal/repository.ts";
import { ProvisioningService } from "#src/services/provisioning/service.ts";
import { DEFAULT_ROLE } from "#src/services/role/policy.ts";
import { OidcLoginRepository } from "#src/services/session/oidc-login-repository.ts";
import { SessionService } from "#src/services/session/service.ts";
import { ShareLinkService } from "#src/services/share-link/service.ts";
import { TaskEditService } from "#src/services/task-edit/service.ts";
import { IanaTimezoneService } from "#src/services/timezone/iana.ts";
import { TrashService } from "#src/services/trash/service.ts";
import { UserService } from "#src/services/user/index.ts";
import {
	UserRepository,
	type UserWithPrincipal,
} from "#src/services/user/repository.ts";
import { uiRouter } from "./router.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Stub for every service method these routing tests never exercise: dying loudly
// beats a fake value that could mask a wrong route
const die = Effect.fn("router.test.stub")(function* () {
	return yield* Effect.die("stub");
});

const authenticated = new Authenticated({
	principal: {
		principalId: "00000000-0000-4000-8000-000000000001" as PrincipalId,
		userId: "00000000-0000-4000-8000-000000000002" as UserId,
		displayName: Option.some("Test User"),
	},
});

const makeCtx = (path: string, method = "GET"): HttpRequestContext => ({
	requestId: "00000000-0000-4000-8000-000000000000" as RequestId,
	method,
	url: new URL(`http://localhost${path}`),
	headers: new Headers(),
	auth: authenticated,
	clientIp: Option.none(),
	caldavTimezones: null,
	davRoot: "http://localhost/dav",
});

const stubLayers = Layer.mergeAll(
	Layer.succeed(AppConfigService, {
		server: { port: 3000, host: "::" },
		ui: { assetRoot: Option.none() },
		metrics: { enabled: false, port: 9464 },
		database: { url: Redacted.make("postgres://localhost/test") },
		auth: {
			mode: "single-user" as const,
			trustedProxies: "*",
			remoteUserHeader: Option.none<string>(),
			remoteUserAutoProvision: false,
			remoteUserEmailDomain: "remote-user.invalid",
			adminEmail: Option.none(),
			adminPassword: Option.none(),
			adminSlug: Option.none(),
		},
		log: { level: undefined },
		trash: { retentionDays: 30 },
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
	Layer.succeed(AclService, {
		check: die,
		currentUserPrivileges: () => Effect.succeed([]),
		batchCurrentUserPrivileges: () => Effect.succeed(new Map()),
		batchMemberPrivileges: () => Effect.succeed(new Map()),
		batchCheckMembers: () => Effect.succeed(new Set()),
		getAces: die,
		setAces: die,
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
		findClaimByCollection: die,
		listClaimsForExternal: die,
		listClaimsWithExternalForPrincipal: () => Effect.succeed([]),
		countClaimsForExternal: die,
		insertClaim: die,
		clearHttpCache: die,
		updateClaim: die,
		deleteClaim: die,
	}),
	Layer.succeed(SubscriptionService, {
		subscribe: die,
		unsubscribe: die,
	}),
	Layer.succeed(AclRepository, {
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
	Layer.succeed(CollectionRepoTag, {
		findById: die,
		findByIds: die,
		findDeletedById: die,
		findBySlug: die,
		listByOwner: die,
		listDeletedByOwner: die,
		listDeletedOlderThan: die,
		listByAutoManagedKind: die,
		listSharedWithPrincipals: () => Effect.succeed([]),
		insert: die,
		softDelete: die,
		restore: die,
		hardDelete: die,
		relocate: die,
		updateProperties: die,
		reorder: die,
	}),
	Layer.succeed(InstanceRepoTag, {
		findById: die,
		findDeletedById: die,
		findBySlug: die,
		findMembers: die,
		listByCollection: die,
		listDeletedByCollection: die,
		listDeletedOlderThan: die,
		listSharedWithPrincipals: () => Effect.succeed([]),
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
	Layer.succeed(CardIndexRepository, {
		findByText: () => Effect.succeed([]),
		listForCollection: () => Effect.succeed([]),
		countForCollection: () => Effect.succeed(0),
		listForDedup: () => Effect.succeed([]),
		findByUids: () => Effect.succeed([]),
		listWithBday: () => Effect.succeed([]),
	}),
	Layer.succeed(CalIndexRepository, {
		findByTimeRange: () => Effect.succeed([]),
		findByComponentType: () => Effect.succeed([]),
		findOverlappingRange: () => Effect.succeed([]),
		indexRruleOccurrences: () => Effect.void,
	}),
	Layer.succeed(ComponentRepository, {
		insertTree: die,
		loadTree: () => Effect.succeed(Option.none()),
		loadTreesByIds: () => Effect.succeed(new Map()),
		deleteByEntity: die,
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
	Layer.succeed(DatabaseClient, {} as unknown as DbClient),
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
	Layer.succeed(IanaTimezoneService, {
		getVtimezone: () => Option.none(),
		listTzids: () => [],
		isKnownTzid: () => false,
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
	Layer.succeed(EntityRepository, {
		insert: die,
		findById: () => Effect.succeed(Option.none()),
		updateLogicalUid: () => Effect.void,
		softDelete: () => Effect.void,
		existsByUid: () => Effect.succeed(false),
		existsByUidForPrincipal: () => Effect.succeed(false),
		listActiveInstancesWithUid: () => Effect.succeed([]),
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
	Layer.succeed(UserRepository, {
		findById: () => Effect.succeed(Option.none()),
		findBySlug: () => Effect.succeed(Option.none()),
		findByEmail: () => Effect.succeed(Option.none()),
		list: () => Effect.succeed([]),
		softDelete: () => Effect.void,
		create: die,
		update: die,
		findCredential: () => Effect.succeed(Option.none()),
		listAuthSources: () => Effect.succeed([]),
		insertCredential: die,
		deleteCredential: () => Effect.void,
	}),
);

const run = (path: string, method = "GET"): Promise<Response> => {
	const req = new Request(`http://localhost${path}`, { method });
	const ctx = makeCtx(path, method);
	return Effect.provide(uiRouter(req, ctx), stubLayers).pipe(Effect.runPromise);
};

describe("uiRouter", () => {
	it("redirects / to the calendar (the default page)", async () => {
		const res = await run("/");
		expect(res.status).toBe(HTTP_SEE_OTHER);
		expect(res.headers.get("Location")).toBe("/ui/calendar");
	});

	it("redirects /ui to the calendar (the default page)", async () => {
		const res = await run("/ui");
		expect(res.status).toBe(HTTP_SEE_OTHER);
		expect(res.headers.get("Location")).toBe("/ui/calendar");
	});

	it("routes /static/* to staticHandler (404 — no assets in test)", async () => {
		const res = await run("/static/app.js");
		expect(res.status).toBe(HTTP_NOT_FOUND);
	});

	it("returns 404 for unknown paths", async () => {
		const res = await run("/ui/unknown/path/that/does/not/exist");
		expect(res.status).toBe(HTTP_NOT_FOUND);
	});
});
