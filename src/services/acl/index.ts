// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Layer } from "effect";
import { AclRepositoryLive } from "./repository.live.ts";
import { AclServiceLive } from "./service.live.ts";

export type { ResourceType } from "#src/db/drizzle/schema/index.ts";
export { AclRepositoryLive } from "./repository.live.ts";
export type { AceRow, NewAce } from "./repository.ts";
export { AclRepository } from "./repository.ts";
export { AclServiceAllowAll } from "./service.allow-all.ts";
export { AclServiceLive } from "./service.live.ts";
export { AclService } from "./service.ts";

// ---------------------------------------------------------------------------
// AclDomainLayer — pre-composed service + repository
// Requires: DatabaseClient (provided by InfraLayer in layers.ts)
// ---------------------------------------------------------------------------

// Merging the repo lets handlers (e.g. the "shared with me" page) reach
// AclRepository directly for cheap lookups like getGroupPrincipalIds without
// going through the service tag.
export const AclDomainLayer = Layer.mergeAll(
	AclServiceLive.pipe(Layer.provide(AclRepositoryLive)),
	AclRepositoryLive,
);
