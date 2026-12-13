// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer, Option, Redacted } from "effect";
import { randomBase64Url } from "#src/data/base64url.ts";
import { traced } from "#src/observability/traced.ts";
import {
	CryptoService,
	type CryptoServiceShape,
} from "#src/platform/crypto.ts";
import {
	AppPasswordRepository,
	type AppPasswordRepositoryShape,
} from "#src/services/app-password/repository.ts";
import {
	AppPasswordService,
	type AppPasswordServiceShape,
	type GeneratedAppPassword,
} from "#src/services/app-password/service.ts";

// ---------------------------------------------------------------------------
// Live AppPasswordService.
// ---------------------------------------------------------------------------

const USERNAME_BYTES = 9; // 12 base64url chars
const SECRET_BYTES = 24; // 32 base64url chars

/** Mints a username/secret pair, stores only the secret's hash */
const generateAppPassword = traced("AppPasswordService.generate")(function* (
	deps: {
		readonly repo: AppPasswordRepositoryShape;
		readonly hasher: CryptoServiceShape;
	},
	input: Parameters<AppPasswordServiceShape["generate"]>[0],
) {
	const username = `ap-${randomBase64Url(USERNAME_BYTES)}`;
	const secret = randomBase64Url(SECRET_BYTES);
	const hash = yield* deps.hasher.hashPassword(Redacted.make(secret));
	yield* deps.repo.create({
		userId: input.userId,
		username,
		label: Option.getOrNull(input.label),
		authCredential: hash,
	});
	return {
		username,
		password: Redacted.make(secret),
		label: input.label,
	} satisfies GeneratedAppPassword;
});

export const AppPasswordServiceLive = Layer.effect(
	AppPasswordService,
	Effect.gen(function* () {
		const repo = yield* AppPasswordRepository;
		const hasher = yield* CryptoService;

		return {
			generate: (input) => generateAppPassword({ repo, hasher }, input),
			list: (userId) => repo.listByUser(userId),
			revoke: (userId, id) => repo.deleteForUser(userId, id),
		};
	}),
);
