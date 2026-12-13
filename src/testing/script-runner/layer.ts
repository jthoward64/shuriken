// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer, References } from "effect";
import { BasicAuthLayer } from "#src/auth/layers/basic.ts";
import { AppConfigService, type AppConfigType } from "#src/config.ts";
import type { DatabaseClient } from "#src/db/client.ts";
import { ClientJsService } from "#src/http/ui/client/index.ts";
import { CssService } from "#src/http/ui/css/index.ts";
import { PageCacheServiceLive } from "#src/http/ui/page-cache/index.ts";
import type { CryptoService } from "#src/platform/crypto.ts";
import { FileService } from "#src/platform/file.ts";
import { NetworkGuardServiceLive } from "#src/platform/network-guard.ts";
import { AclDomainLayer, AclRepositoryLive } from "#src/services/acl/index.ts";
import { AppPasswordRepositoryLive } from "#src/services/app-password/repository.live.ts";
import { AppPasswordServiceLive } from "#src/services/app-password/service.live.ts";
import { BirthdayServiceLive } from "#src/services/birthday/service.live.ts";
import { BulkJobRepositoryLive } from "#src/services/bulk-job/index.ts";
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
import { SubscriptionServiceLive } from "#src/services/external-calendar/subscription.live.ts";
import { GroupDomainLayer } from "#src/services/group/index.ts";
import { ImipInboundServiceLive } from "#src/services/imip/inbound.live.ts";
import { InstanceDomainLayer } from "#src/services/instance/index.ts";
import { MailerServiceLive } from "#src/services/mailer/service.live.ts";
import { ObjectWriterLive } from "#src/services/object-writer/service.live.ts";
import { OidcServiceLive } from "#src/services/oidc/service.live.ts";
import { PrincipalDomainLayer } from "#src/services/principal/index.ts";
import { ProvisioningDomainLayer } from "#src/services/provisioning/index.ts";
import { PushDomainLayer } from "#src/services/push/index.ts";
import { SchedulingDomainLayer } from "#src/services/scheduling/index.ts";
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
import { TrashServiceLive } from "#src/services/trash/service.live.ts";
import { UserDomainLayer } from "#src/services/user/index.ts";
import { makeTestConfig, testAppConfig } from "#src/testing/config.ts";
import { TestCryptoLayer } from "#src/testing/env/crypto.ts";
import { makePgliteDatabaseLayer } from "#src/testing/pglite.ts";

// ---------------------------------------------------------------------------
// Test config layer
//
// Provides AppConfigService with basic auth mode and a dummy database URL
// (bypassed by the PGlite layer). Does not read any environment variables.
// ---------------------------------------------------------------------------

const AppConfigTestLayer = Layer.succeed(AppConfigService, testAppConfig);

// ---------------------------------------------------------------------------
// makeScriptRunnerLayer
//
// Returns a fresh layer for one runScript call. Each call clones a fresh
// PGlite database so scripts are fully isolated from each other.
//
// The layer mirrors AppLayer from src/layers.ts but substitutes:
//   - AppConfigTestLayer     instead of AppConfigLive   (no env-var reads)
//   - makePgliteDatabaseLayer() instead of DatabaseClientLive (in-memory DB)
//   - TestCryptoLayer        instead of CryptoServiceLive (no real hashing)
//   - BasicAuthLayer         always (multi-user support via Basic auth)
// ---------------------------------------------------------------------------

export const makeScriptRunnerLayer = (overrides?: Partial<AppConfigType>) => {
	const merged: AppConfigType = makeTestConfig(overrides);
	const configLayer =
		overrides === undefined
			? AppConfigTestLayer
			: Layer.succeed(AppConfigService, merged);
	const testInfraLayer = Layer.mergeAll(
		configLayer,
		makePgliteDatabaseLayer(),
		TestCryptoLayer,
	);

	const withTestInfra = <A, E>(
		layer: Layer.Layer<A, E, DatabaseClient | CryptoService>,
	) => layer.pipe(Layer.provide(testInfraLayer));

	// Services whose own repository also needs the test infrastructure: name the
	// repository layer so the service composes in one flat step.
	const sessionServiceLayer = SessionServiceLive.pipe(
		Layer.provide(
			Layer.mergeAll(testInfraLayer, withTestInfra(SessionRepositoryLive)),
		),
	);
	const appPasswordServiceLayer = AppPasswordServiceLive.pipe(
		Layer.provide(
			Layer.mergeAll(testInfraLayer, withTestInfra(AppPasswordRepositoryLive)),
		),
	);

	const testBaseLayer = Layer.mergeAll(
		testInfraLayer,
		Layer.succeed(References.MinimumLogLevel, "None"),
		BasicAuthLayer.pipe(Layer.provide(testInfraLayer)),
		withTestInfra(PrincipalDomainLayer),
		withTestInfra(CollectionDomainLayer),
		withTestInfra(InstanceDomainLayer),
		withTestInfra(AclDomainLayer),
		withTestInfra(AclRepositoryLive),
		withTestInfra(UserDomainLayer),
		withTestInfra(GroupDomainLayer),
		withTestInfra(DomainEntityDomainLayer),
		withTestInfra(TimezoneDomainLayer),
		IanaTimezoneServiceLive,
		withTestInfra(ProvisioningDomainLayer),
		withTestInfra(TombstoneRepositoryLive),
		withTestInfra(BulkJobRepositoryLive),
		withTestInfra(CalIndexRepositoryLive),
		withTestInfra(CardIndexRepositoryLive),
		withTestInfra(UserEmailCredentialRepositoryLive),
		withTestInfra(ExternalCalendarRepositoryLive),
		PushDomainLayer.pipe(Layer.provide(testInfraLayer)),
		withTestInfra(ShareLinkRepositoryLive),
		withTestInfra(SessionRepositoryLive),
		sessionServiceLayer,
		withTestInfra(OidcLoginRepositoryLive),
		OidcServiceLive.pipe(Layer.provide(testInfraLayer)),
		withTestInfra(AppPasswordRepositoryLive),
		appPasswordServiceLayer,
	);

	// Domain services over the base layer. The ones other services depend on are
	// named so nothing has to re-derive them inside a nested provide.
	const withTestBase = <A, E, R>(layer: Layer.Layer<A, E, R>) =>
		Layer.provide(layer, testBaseLayer);
	const birthdayServiceLayer = withTestBase(BirthdayServiceLive);
	const emailCredentialServiceLayer = withTestBase(EmailCredentialServiceLive);
	const mailerServiceLayer = MailerServiceLive.pipe(
		Layer.provide(Layer.mergeAll(testBaseLayer, emailCredentialServiceLayer)),
	);
	const schedulingLayer = SchedulingDomainLayer.pipe(
		Layer.provide(Layer.mergeAll(testBaseLayer, mailerServiceLayer)),
	);

	const objectWriterLayer = ObjectWriterLive.pipe(
		Layer.provide(
			Layer.mergeAll(testBaseLayer, birthdayServiceLayer, schedulingLayer),
		),
	);
	const calEditServiceLayer = CalEditServiceLive.pipe(
		Layer.provide(Layer.mergeAll(testBaseLayer, objectWriterLayer)),
	);

	const testStubsLayer = Layer.mergeAll(
		Layer.succeed(FileService, {
			readText: () => Effect.die("stub"),
			readBytes: () => Effect.die("stub"),
			exists: () => Effect.succeed(false),
			mimeType: () => undefined,
		}),
		Layer.succeed(CssService, {
			asset: {
				identity: { body: new Uint8Array(), etag: '"test"' },
				encoded: new Map(),
			},
		}),
		Layer.succeed(ClientJsService, { assets: new Map() }),
		PageCacheServiceLive,
	);

	return Layer.mergeAll(
		testBaseLayer,
		schedulingLayer,
		objectWriterLayer,
		SubscriptionServiceLive.pipe(
			Layer.provide(Layer.mergeAll(testBaseLayer, NetworkGuardServiceLive)),
		),
		birthdayServiceLayer,
		CardEditServiceLive.pipe(
			Layer.provide(Layer.mergeAll(testBaseLayer, birthdayServiceLayer)),
		),
		withTestBase(ContactCleanupServiceLive),
		withTestBase(ContactMergeServiceLive),
		calEditServiceLayer,
		TaskEditServiceLive.pipe(
			Layer.provide(Layer.mergeAll(testBaseLayer, objectWriterLayer)),
		),
		withTestBase(ShareLinkServiceLive),
		withTestBase(TrashServiceLive),
		emailCredentialServiceLayer,
		mailerServiceLayer,
		ImipInboundServiceLive.pipe(
			Layer.provide(Layer.mergeAll(testBaseLayer, schedulingLayer)),
		),
		testStubsLayer,
	);
};
