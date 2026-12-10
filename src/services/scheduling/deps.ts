// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// SchedulingDeps - the collaborators the scheduling operations run against
//
// Resolved once when SchedulingServiceLive is built and threaded explicitly
// into the operation modules, so each one stays a top-level function.
// ---------------------------------------------------------------------------

import type { DbClient } from "#src/db/client.ts";
import type { AclServiceShape } from "#src/services/acl/service.ts";
import type { CollectionRepositoryShape } from "#src/services/collection/repository.ts";
import type { ComponentRepositoryShape } from "#src/services/component/repository.ts";
import type { EntityRepositoryShape } from "#src/services/entity/repository.ts";
import type { InstanceServiceShape } from "#src/services/instance/service.ts";
import type { MailerServiceShape } from "#src/services/mailer/service.ts";
import type { PrincipalRepositoryShape } from "#src/services/principal/repository.ts";
import type { IanaTimezoneServiceShape } from "#src/services/timezone/iana.ts";
import type { SchedulingRepositoryShape } from "./repository.ts";

export interface SchedulingDeps {
	readonly repo: SchedulingRepositoryShape;
	readonly principalRepo: PrincipalRepositoryShape;
	readonly componentRepo: ComponentRepositoryShape;
	readonly entityRepo: EntityRepositoryShape;
	readonly instanceSvc: InstanceServiceShape;
	readonly aclSvc: AclServiceShape;
	readonly collectionRepo: CollectionRepositoryShape;
	readonly iana: IanaTimezoneServiceShape;
	readonly mailer: MailerServiceShape;
	readonly db: DbClient;
}
