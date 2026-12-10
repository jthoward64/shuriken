// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option } from "effect";
import { UserId } from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { parseEmail } from "#src/domain/types/strings.ts";
import {
	randomSlugSuffix,
	slugFromEmail,
	toPrincipal,
} from "#src/services/oidc/map-user.ts";
import { ProvisioningService } from "#src/services/provisioning/service.ts";
import { UserRepository } from "#src/services/user/repository.ts";

/** auth_user source of an identity a trusted proxy asserted */
export const REMOTE_USER_SOURCE = "remote_user";

/**
 * The principal a trusted proxy names: the user holding that remote identity,
 * or, when `autoProvision`, a new one with a calendar and address book, as
 * Radicale's predefined collections give a first-time user. The proxy supplies
 * no email, so a new user's address is `<name>@<emailDomain>`.
 */
export const resolveRemoteUser = Effect.fn("auth.remoteUser.resolve")(
	function* (
		name: string,
		opts: { readonly autoProvision: boolean; readonly emailDomain: string },
	) {
		const users = yield* UserRepository;
		const credential = yield* users.findCredential(REMOTE_USER_SOURCE, name);
		const known = yield* Option.match(credential, {
			onNone: () => Effect.succeed(Option.none()),
			onSome: (c) => users.findById(UserId(c.userId)),
		});
		if (Option.isSome(known) || !opts.autoProvision) {
			return Option.map(known, toPrincipal);
		}
		const email = `${name}@${opts.emailDomain}`;
		const provisioning = yield* ProvisioningService;
		const provision = (slug: string) =>
			provisioning.provisionUser({
				email: parseEmail(email),
				name,
				slug: Slug(slug),
			});
		const baseSlug = slugFromEmail(email);
		const provisioned = yield* provision(baseSlug).pipe(
			Effect.catchTag("ConflictError", () =>
				provision(`${baseSlug}-${randomSlugSuffix()}`),
			),
		);
		yield* users.insertCredential({
			userId: UserId(provisioned.user.user.id),
			authSource: REMOTE_USER_SOURCE,
			authId: name,
			authCredential: Option.none(),
		});
		yield* Effect.logInfo("auth.remoteUser: provisioned", {
			slug: provisioned.user.principal.slug,
		});
		return Option.some(toPrincipal(provisioned.user));
	},
);
