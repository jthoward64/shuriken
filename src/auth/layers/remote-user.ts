// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Option, type Semaphore } from "effect";
import { UserId } from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { parseEmail } from "#src/domain/types/strings.ts";
import { traced } from "#src/observability/traced.ts";
import {
	randomSlugSuffix,
	slugFromEmail,
	toPrincipal,
} from "#src/services/oidc/map-user.ts";
import { ProvisioningService } from "#src/services/provisioning/service.ts";
import { UserRepository } from "#src/services/user/repository.ts";

/** auth_user source of an identity a trusted proxy asserted */
export const REMOTE_USER_SOURCE = "remote_user";

/** The user already holding this remote identity */
const findKnown = traced("auth.remoteUser.findKnown")(function* (name: string) {
	const users = yield* UserRepository;
	const credential = yield* users.findCredential(REMOTE_USER_SOURCE, name);
	return yield* Option.match(credential, {
		onNone: () => Effect.succeed(Option.none()),
		onSome: (c) => users.findById(UserId(c.userId)),
	});
});

/** Create the user for a remote identity, with its credential, calendar and address book; the proxy supplies no email, so its address is `<name>@<emailDomain>` */
const provisionRemoteUser = traced("auth.remoteUser.provision")(function* (
	name: string,
	emailDomain: string,
) {
	const users = yield* UserRepository;
	const email = `${name}@${emailDomain}`;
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
	return provisioned.user;
});

/**
 * The principal a trusted proxy names: the user holding that remote identity,
 * or, when `autoProvision`, a new one, as Radicale's predefined collections
 * give a first-time user. A client's first requests often arrive together, so
 * provisioning runs under `lock` and looks again once it holds it.
 */
export const resolveRemoteUser = traced("auth.remoteUser.resolve")(function* (
	name: string,
	opts: {
		readonly autoProvision: boolean;
		readonly emailDomain: string;
		readonly lock: Semaphore.Semaphore;
	},
) {
	const known = yield* findKnown(name);
	if (Option.isSome(known) || !opts.autoProvision) {
		return Option.map(known, toPrincipal);
	}
	const user = yield* Effect.flatMap(findKnown(name), (again) =>
		Option.match(again, {
			onSome: Effect.succeed,
			onNone: () => provisionRemoteUser(name, opts.emailDomain),
		}),
	).pipe(opts.lock.withPermits(1));
	return Option.some(toPrincipal(user));
});
