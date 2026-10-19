// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect } from "effect";
import { PushCryptoError } from "#src/services/push/errors.ts";

/** Runs a Web Crypto call, tagging any rejection with the operation that failed */
export const tryCrypto = <A>(
	operation: string,
	f: () => Promise<A>,
): Effect.Effect<A, PushCryptoError> =>
	Effect.tryPromise({
		try: f,
		catch: (cause) => new PushCryptoError({ operation, cause }),
	});
