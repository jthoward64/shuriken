// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// biome-ignore-all lint/performance/noBarrelFile: the service tags are re-exported for handler R-type annotations
import { Effect, Layer, Logger } from "effect";
import { DevTools } from "effect/devtools";
import { CompositeAuthLayer } from "#src/auth/index.ts";
import { AppConfigLive, AppConfigService, LogLevelLive } from "#src/config.ts";
import {
	type DatabaseClient,
	DatabaseClientLive,
	PgClientLive,
} from "#src/db/client.ts";
import { QueryTracerLive } from "#src/db/query-tracer.ts";
import { ClientJsServiceLive } from "#src/http/ui/client/index.ts";
import { CssServiceLive } from "#src/http/ui/css/index.ts";
import { PageCacheServiceLive } from "#src/http/ui/page-cache/index.ts";
import { SpanTracingLive } from "#src/observability/traced.ts";
import { type CryptoService, CryptoServiceLive } from "#src/platform/crypto.ts";
import { FileServiceLive } from "#src/platform/file.ts";
import { NetworkGuardServiceLive } from "#src/platform/network-guard.ts";
import { TcpServerLive } from "#src/platform/tcp.ts";
import { AclDomainLayer } from "#src/services/acl/index.ts";
import { AppPasswordRepositoryLive } from "#src/services/app-password/repository.live.ts";
import { AppPasswordServiceLive } from "#src/services/app-password/service.live.ts";
import { BirthdaySchedulerLayer } from "#src/services/birthday/scheduler.live.ts";
import { BirthdayServiceLive } from "#src/services/birthday/service.live.ts";
import {
	BulkJobRepositoryLive,
	BulkJobSweepLayer,
} from "#src/services/bulk-job/index.ts";
import { CalEditServiceLive } from "#src/services/cal-edit/service.live.ts";
import { CalIndexRepositoryLive } from "#src/services/cal-index/index.ts";
import { CardEditServiceLive } from "#src/services/card-edit/service.live.ts";
import { CardIndexRepositoryLive } from "#src/services/card-index/index.ts";
import { CollectionDomainLayer } from "#src/services/collection/index.ts";
import { ContactCleanupServiceLive } from "#src/services/contact-cleanup/service.live.ts";
import { ContactMergeServiceLive } from "#src/services/contact-merge/service.live.ts";
import { DomainEntityDomainLayer } from "#src/services/domain-entity/index.ts";
import { UserEmailCredentialRepositoryLive } from "#src/services/email-credential/repository.live.ts";
import { EmailCredentialServiceLive } from "#src/services/email-credential/service.live.ts";
import { ExternalCalendarRepositoryLive } from "#src/services/external-calendar/repository.live.ts";
import { ExternalCalendarSchedulerLayer } from "#src/services/external-calendar/scheduler.live.ts";
import { SubscriptionServiceLive } from "#src/services/external-calendar/subscription.live.ts";
import { ExternalCalendarSyncLayer } from "#src/services/external-calendar/sync.live.ts";
import { GroupDomainLayer } from "#src/services/group/index.ts";
import { ImipInboundServiceLive } from "#src/services/imip/inbound.live.ts";
import { LmtpServerLayer } from "#src/services/imip/lmtp-server.ts";
import { InstanceDomainLayer } from "#src/services/instance/index.ts";
import { MailerServiceLive } from "#src/services/mailer/service.live.ts";
import { ObjectWriterLive } from "#src/services/object-writer/service.live.ts";
import { OidcServiceLive } from "#src/services/oidc/service.live.ts";
import { PrincipalDomainLayer } from "#src/services/principal/index.ts";
import { ProvisioningDomainLayer } from "#src/services/provisioning/index.ts";
import { PushTransportLive } from "#src/services/push/delivery.ts";
import { PushDomainLayer } from "#src/services/push/index.ts";
import { PushWorkerLayer } from "#src/services/push/worker.live.ts";
import { SchedulingDomainLayer } from "#src/services/scheduling/index.ts";
import { ImipOutboxWorkerLayer } from "#src/services/scheduling/outbox-worker.live.ts";
import { SessionCleanupLayer } from "#src/services/session/cleanup.live.ts";
import { OidcLoginRepositoryLive } from "#src/services/session/oidc-login-repository.live.ts";
import { SessionRepositoryLive } from "#src/services/session/repository.live.ts";
import { SessionServiceLive } from "#src/services/session/service.live.ts";
import { ShareLinkRepositoryLive } from "#src/services/share-link/repository.live.ts";
import { ShareLinkServiceLive } from "#src/services/share-link/service.live.ts";
import { TaskEditServiceLive } from "#src/services/task-edit/service.live.ts";
import {
	IanaTimezoneServiceLive,
	TimezoneDomainLayer,
} from "#src/services/timezone/index.ts";
import { TombstoneRepositoryLive } from "#src/services/tombstone/index.ts";
import { TrashPurgeLayer } from "#src/services/trash/purge.live.ts";
import { TrashServiceLive } from "#src/services/trash/service.live.ts";
import { UserDomainLayer } from "#src/services/user/index.ts";

// ---------------------------------------------------------------------------
// Infrastructure layer — foundational services shared by all domain layers
//
// AppConfigLive reads all env vars once. DatabaseClientLive depends on it for
// DATABASE_URL; we satisfy that dependency here so InfraLayer is self-contained.
// ---------------------------------------------------------------------------

// One PgClient for the whole process: Drizzle runs its queries through it, and
// the WebDAV-Push listener takes its LISTEN connection from the same pool
// (`acquireForStream` gives the stream its own connection without a second
// pool's worth of sockets).
const PgClientFull = PgClientLive.pipe(Layer.provide(AppConfigLive));

export const InfraLayer = Layer.mergeAll(
	AppConfigLive,
	PgClientFull,
	DatabaseClientLive.pipe(Layer.provide(PgClientFull)),
	QueryTracerLive.pipe(Layer.provide(AppConfigLive)),
	SpanTracingLive.pipe(Layer.provide(AppConfigLive)),
	CryptoServiceLive,
);

// ---------------------------------------------------------------------------
// DevTools layer — only active when NODE_ENV=development
// ---------------------------------------------------------------------------

const DevToolsLayer = Layer.provide(
	Layer.unwrap(
		Effect.gen(function* () {
			const { nodeEnv } = yield* AppConfigService;
			return nodeEnv === "development" ? DevTools.layer() : Layer.empty;
		}),
	),
	InfraLayer,
);

// ---------------------------------------------------------------------------
// Session / OIDC / app-password layers — built over InfraLayer.
// ---------------------------------------------------------------------------

const SessionRepositoryFull = SessionRepositoryLive.pipe(
	Layer.provide(InfraLayer),
);
const OidcLoginRepositoryFull = OidcLoginRepositoryLive.pipe(
	Layer.provide(InfraLayer),
);
const SessionServiceFull = SessionServiceLive.pipe(
	Layer.provide(Layer.mergeAll(InfraLayer, SessionRepositoryFull)),
);
const AppPasswordRepositoryFull = AppPasswordRepositoryLive.pipe(
	Layer.provide(InfraLayer),
);
const AppPasswordServiceFull = AppPasswordServiceLive.pipe(
	Layer.provide(Layer.mergeAll(InfraLayer, AppPasswordRepositoryFull)),
);
const OidcServiceFull = OidcServiceLive.pipe(Layer.provide(InfraLayer));

// ---------------------------------------------------------------------------
// Auth layer - composite implementation; tries auto-login → session → remote
// user → basic on every request and returns the first authenticated result.
// ---------------------------------------------------------------------------

// The remote-user step finds and provisions users
const AuthUsers = UserDomainLayer.pipe(Layer.provide(InfraLayer));
const AuthProvisioning = ProvisioningDomainLayer.pipe(
	Layer.provide(InfraLayer),
);

export const AuthLayer = CompositeAuthLayer.pipe(
	Layer.provide(
		Layer.mergeAll(InfraLayer, SessionServiceFull, AuthUsers, AuthProvisioning),
	),
);

// ---------------------------------------------------------------------------
// Domain layer helper — each domain layer needs DatabaseClient from InfraLayer
// ---------------------------------------------------------------------------

const withInfra = <A, E>(
	layer: Layer.Layer<A, E, DatabaseClient | CryptoService>,
) => layer.pipe(Layer.provide(InfraLayer));

// ---------------------------------------------------------------------------
// AppLayer — full production layer composition
//
// To add a future service (CalendarService, SchedulingService, SyncService):
//   1. Create src/services/<name>/ with the 5-file pattern
//   2. Add `withInfra(<Name>DomainLayer)` here
// ---------------------------------------------------------------------------

// BaseAppLayer — all services except those with cross-domain dependencies.
const BaseAppLayer = Layer.mergeAll(
	Logger.layer([Logger.consolePretty()]),
	LogLevelLive,
	InfraLayer,
	AuthLayer,
	DevToolsLayer,
	withInfra(PrincipalDomainLayer),
	withInfra(CollectionDomainLayer),
	withInfra(InstanceDomainLayer),
	withInfra(AclDomainLayer),
	withInfra(UserDomainLayer),
	withInfra(GroupDomainLayer),
	withInfra(DomainEntityDomainLayer),
	// Also needs AppConfigService for the VAPID override, so it takes the
	// whole InfraLayer rather than going through withInfra. Building it
	// resolves the push key material, minting it on first boot.
	PushDomainLayer.pipe(Layer.provide(InfraLayer)),
	withInfra(TimezoneDomainLayer),
	IanaTimezoneServiceLive,
	ProvisioningDomainLayer.pipe(Layer.provide(InfraLayer)),
	TombstoneRepositoryLive.pipe(Layer.provide(InfraLayer)),
	BulkJobRepositoryLive.pipe(Layer.provide(InfraLayer)),
	ExternalCalendarRepositoryLive.pipe(Layer.provide(InfraLayer)),
	CalIndexRepositoryLive.pipe(Layer.provide(InfraLayer)),
	CardIndexRepositoryLive.pipe(Layer.provide(InfraLayer)),
	UserEmailCredentialRepositoryLive.pipe(Layer.provide(InfraLayer)),
	ShareLinkRepositoryLive.pipe(Layer.provide(InfraLayer)),
	SessionRepositoryFull,
	SessionServiceFull,
	OidcLoginRepositoryFull,
	OidcServiceFull,
	AppPasswordRepositoryFull,
	AppPasswordServiceFull,
	FileServiceLive,
	CssServiceLive.pipe(Layer.provide([FileServiceLive, AppConfigLive])),
	ClientJsServiceLive.pipe(Layer.provide([FileServiceLive, AppConfigLive])),
	PageCacheServiceLive,
);

// AppLayer — adds SchedulingDomainLayer, which depends on cross-domain services
// already provided by BaseAppLayer (DatabaseClient, AclService, ComponentRepository,
// EntityRepository, InstanceService, PrincipalRepository, CryptoService).
// Merge both: BaseAppLayer is used to satisfy SchedulingDomainLayer's requirements
// and Effect's Layer sharing ensures services are only initialized once.
// SyncLayer materializes the sync service (with its bundled HttpClient).
// We hold a named reference so the scheduler can consume it AND it gets
// merged into the final AppLayer once.
const ExternalCalendarSyncFull = ExternalCalendarSyncLayer.pipe(
	Layer.provide(BaseAppLayer),
);
const BirthdayServiceFull = BirthdayServiceLive.pipe(
	Layer.provide(BaseAppLayer),
);
const EmailCredentialFull = EmailCredentialServiceLive.pipe(
	Layer.provide(BaseAppLayer),
);
const MailerFull = MailerServiceLive.pipe(
	Layer.provide(Layer.mergeAll(BaseAppLayer, EmailCredentialFull)),
);
const TrashServiceFull = TrashServiceLive.pipe(Layer.provide(BaseAppLayer));
const SchedulingFull = SchedulingDomainLayer.pipe(
	Layer.provide(Layer.mergeAll(BaseAppLayer, MailerFull)),
);
const ObjectWriterFull = ObjectWriterLive.pipe(
	Layer.provide(
		Layer.mergeAll(BaseAppLayer, BirthdayServiceFull, SchedulingFull),
	),
);
const CalEditServiceFull = CalEditServiceLive.pipe(
	Layer.provide(Layer.mergeAll(BaseAppLayer, ObjectWriterFull)),
);
const ImipInboundFull = ImipInboundServiceLive.pipe(
	Layer.provide(Layer.mergeAll(BaseAppLayer, SchedulingFull)),
);

// The outbound half of push delivery: a guarded POST to a client-supplied URL,
// so it needs the SSRF guard as well as configuration.
const PushTransportFull = PushTransportLive.pipe(
	Layer.provide(Layer.mergeAll(InfraLayer, NetworkGuardServiceLive)),
);

export const AppLayer = Layer.mergeAll(
	BaseAppLayer,
	SessionCleanupLayer.pipe(Layer.provide(BaseAppLayer)),
	TrashServiceFull,
	// Trash purge sweep fiber — no-op when trash.retentionDays === 0 (deletes
	// are already immediate hard-deletes in that mode; see TrashPurgeLayer).
	TrashPurgeLayer.pipe(Layer.provide(BaseAppLayer)),
	SchedulingFull,
	ObjectWriterFull,
	ExternalCalendarSyncFull,
	SubscriptionServiceLive.pipe(
		Layer.provide(Layer.mergeAll(BaseAppLayer, NetworkGuardServiceLive)),
	),
	CardEditServiceLive.pipe(
		Layer.provide(Layer.mergeAll(BaseAppLayer, BirthdayServiceFull)),
	),
	ContactCleanupServiceLive.pipe(Layer.provide(BaseAppLayer)),
	ContactMergeServiceLive.pipe(Layer.provide(BaseAppLayer)),
	CalEditServiceFull,
	TaskEditServiceLive.pipe(
		Layer.provide(Layer.mergeAll(BaseAppLayer, ObjectWriterFull)),
	),
	ShareLinkServiceLive.pipe(Layer.provide(BaseAppLayer)),
	EmailCredentialFull,
	MailerFull,
	ImipInboundFull,
	LmtpServerLayer.pipe(
		Layer.provide(Layer.mergeAll(BaseAppLayer, ImipInboundFull, TcpServerLive)),
	),
	BirthdayServiceFull,
	ExternalCalendarSchedulerLayer.pipe(
		Layer.provide(Layer.mergeAll(BaseAppLayer, ExternalCalendarSyncFull)),
	),
	// Birthday sweep fiber — periodic full reconcile of every auto-managed
	// "birthdays" collection from the principal's vCards.
	BirthdaySchedulerLayer.pipe(
		Layer.provide(Layer.mergeAll(BaseAppLayer, BirthdayServiceFull)),
	),
	// Bulk-job sweep fiber — reconciles jobs abandoned by a process restart and
	// evicts expired result blobs (contacts export/bulk-download .vcf bytes).
	BulkJobSweepLayer.pipe(Layer.provide(BaseAppLayer)),
	// WebDAV-Push delivery fibers — a LISTEN on the channel the push triggers
	// notify, plus a sweep. Needs PgClient for LISTEN (Drizzle does not expose
	// it) and the network guard for the outbound POST to the push service.
	PushWorkerLayer.pipe(
		Layer.provide(Layer.mergeAll(BaseAppLayer, PushTransportFull)),
	),
	// iMIP outbox delivery fibers - a LISTEN on the channel the outbox trigger
	// notifies, plus a sweep. Needs PgClient for LISTEN.
	ImipOutboxWorkerLayer.pipe(
		Layer.provide(Layer.mergeAll(BaseAppLayer, SchedulingFull)),
	),
);

// ---------------------------------------------------------------------------
// Re-export all service tags for use in handler R-type annotations
// ---------------------------------------------------------------------------

export { AuthService } from "#src/auth/service.ts";
export { DatabaseClient } from "#src/db/client.ts";
export { CssService } from "#src/http/ui/css/index.ts";
export { PageCacheService } from "#src/http/ui/page-cache/index.ts";
export { CryptoService } from "#src/platform/crypto.ts";
export { FileService } from "#src/platform/file.ts";
export { AclService } from "#src/services/acl/index.ts";
export { AppPasswordService } from "#src/services/app-password/service.ts";
export { BirthdayService } from "#src/services/birthday/service.ts";
export {
	BulkJobRepository,
	type BulkJobRow,
	type ChunkedJobSpec,
	runChunkedJob,
} from "#src/services/bulk-job/index.ts";
export { CalEditService } from "#src/services/cal-edit/service.ts";
export {
	type CalComponentType,
	CalIndexRepository,
} from "#src/services/cal-index/index.ts";
export { CardEditService } from "#src/services/card-edit/service.ts";
export {
	type CardCollation,
	type CardIndexField,
	CardIndexRepository,
	type CardMatchType,
} from "#src/services/card-index/index.ts";
export {
	CollectionRepository,
	CollectionService,
} from "#src/services/collection/index.ts";
export { DomainEntityService } from "#src/services/domain-entity/index.ts";
export { UserEmailCredentialRepository } from "#src/services/email-credential/repository.ts";
export { EmailCredentialService } from "#src/services/email-credential/service.ts";
export {
	type ExternalCalendarClaimRow,
	ExternalCalendarRepository,
	type ExternalCalendarRow,
} from "#src/services/external-calendar/repository.ts";
export { SubscriptionService } from "#src/services/external-calendar/subscription.ts";
export { ExternalCalendarSyncService } from "#src/services/external-calendar/sync.ts";
export {
	GroupRepository,
	GroupService,
} from "#src/services/group/index.ts";
export { ImipInboundService } from "#src/services/imip/inbound.ts";
export {
	InstanceRepository,
	InstanceService,
} from "#src/services/instance/index.ts";
export { MailerService } from "#src/services/mailer/service.ts";
export { ObjectWriter } from "#src/services/object-writer/service.ts";
export { OidcService } from "#src/services/oidc/service.ts";
export {
	PrincipalRepository,
	PrincipalService,
} from "#src/services/principal/index.ts";
export { PushRepository, PushService } from "#src/services/push/index.ts";
export { SchedulingService } from "#src/services/scheduling/index.ts";
export { OidcLoginRepository } from "#src/services/session/oidc-login-repository.ts";
export { SessionRepository } from "#src/services/session/repository.ts";
export { SessionService } from "#src/services/session/service.ts";
export { ShareLinkRepository } from "#src/services/share-link/repository.ts";
export { ShareLinkService } from "#src/services/share-link/service.ts";
export { TaskEditService } from "#src/services/task-edit/service.ts";
export {
	CalTimezoneRepository,
	IanaTimezoneService,
} from "#src/services/timezone/index.ts";
export {
	TombstoneRepository,
	type TombstoneRow,
} from "#src/services/tombstone/index.ts";
export { TrashService } from "#src/services/trash/service.ts";
export {
	UserRepository,
	UserService,
} from "#src/services/user/index.ts";
