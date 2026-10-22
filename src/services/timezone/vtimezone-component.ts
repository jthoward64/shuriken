// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import { decodeICalendar } from "#src/data/icalendar/codec.ts";
import {
	type ResolutionZone,
	UTC,
} from "#src/data/icalendar/resolve-floating.ts";
import type { IrComponent, IrDocument } from "#src/data/ir.ts";
import { IanaTimezoneService } from "./iana.ts";

/**
 * VTIMEZONE component for a resolution zone, absent when none is needed or
 * available. UTC is self-describing, and a zone the library cannot render is
 * not worth failing an invitation over - the anchored values still carry a
 * TZID the recipient's own tz database can resolve.
 */
export const resolveVtimezoneComponent = (
	zone: ResolutionZone,
): Effect.Effect<Option.Option<IrComponent>, never, IanaTimezoneService> =>
	Effect.gen(function* () {
		if (zone === UTC) {
			return Option.none();
		}
		const iana = yield* IanaTimezoneService;
		const text = iana.getVtimezone(zone);
		if (Option.isNone(text)) {
			return Option.none();
		}
		const docOpt = yield* decodeICalendar(text.value).pipe(
			Effect.map(Option.some),
			Effect.catchCause(() => Effect.succeed(Option.none<IrDocument>())),
		);
		return Option.flatMap(docOpt, (doc) =>
			doc.kind === "icalendar"
				? Option.fromNullishOr(
						doc.root.components.find((c) => c.name === "VTIMEZONE"),
					)
				: Option.none(),
		);
	});
