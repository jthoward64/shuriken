// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option, SchemaIssue } from "effect";

/**
 * Lift a throwing raw/IR conversion into a schema transform.
 *
 * The tree converters signal values they cannot represent by throwing, which a
 * `Schema.decodeTo` transform cannot carry; this restates the failure as the
 * schema issue the surrounding codec reports.
 */
export const tryConvert =
	<From, To>(convert: (value: From) => To) =>
	(value: From): Effect.Effect<To, SchemaIssue.InvalidValue> =>
		Effect.try({
			try: () => convert(value),
			catch: (e) =>
				new SchemaIssue.InvalidValue(Option.some(value), {
					message: String(e),
				}),
		});
