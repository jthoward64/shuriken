// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

export {
	IanaTimezoneService,
	IanaTimezoneServiceLive,
	type IanaTimezoneServiceShape,
} from "./iana.ts";
export { CalTimezoneRepositoryLive } from "./repository.live.ts";
export { CalTimezoneRepository, type CalTimezoneRow } from "./repository.ts";

// ---------------------------------------------------------------------------
// TimezoneDomainLayer — repository only (no service layer for cal_timezone)
// Requires: DatabaseClient (provided by InfraLayer in layers.ts)
// ---------------------------------------------------------------------------

export { CalTimezoneRepositoryLive as TimezoneDomainLayer } from "./repository.live.ts";
