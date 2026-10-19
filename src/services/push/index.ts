// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------
// WebDAV-Push domain layer.
//
// Requires: DatabaseClient, AppConfigService (provided by InfraLayer in
// src/layers.ts). Building this layer resolves the server's key material,
// minting it on first boot.
// ---------------------------------------------------------------------------

import { Layer } from "effect";
import { PushRepositoryLive } from "./repository.live.ts";
import { PushServiceLive } from "./service.live.ts";

export { PushRepositoryLive } from "./repository.live.ts";
export { PushRepository } from "./repository.ts";
export { PushServiceLive } from "./service.live.ts";
export { PushService } from "./service.ts";

export const PushDomainLayer = PushServiceLive.pipe(
	Layer.provideMerge(PushRepositoryLive),
);
