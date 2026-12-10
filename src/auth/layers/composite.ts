// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	type Context,
	Effect,
	Layer,
	Option,
	Redacted,
	Ref,
	Result,
	Semaphore,
} from "effect";
import { Temporal } from "temporal-polyfill";
import { authenticateBasic, parseBasicAuth } from "#src/auth/layers/basic.ts";
import { resolveRemoteUser } from "#src/auth/layers/remote-user.ts";
import { resolveAutoLoginPrincipal } from "#src/auth/layers/single-user.ts";
import {
	emptyRateLimitState,
	isRateLimited,
	type RateLimitConfig,
	type RateLimitState,
	recordFailure,
} from "#src/auth/rate-limit.ts";
import { AuthService } from "#src/auth/service.ts";
import { AppConfigService } from "#src/config.ts";
import { DatabaseClient, type DbClient } from "#src/db/client.ts";
import {
	Authenticated,
	type AuthResult,
	Unauthenticated,
} from "#src/domain/types/dav.ts";
import { Email } from "#src/domain/types/strings.ts";
import { getCookie, SESSION_COOKIE } from "#src/http/cookie.ts";
import { isClientTrusted } from "#src/http/trusted-proxy.ts";
import {
	CryptoService,
	type CryptoServiceShape,
} from "#src/platform/crypto.ts";
import type { ProvisioningService } from "#src/services/provisioning/service.ts";
import {
	SessionService,
	type SessionServiceShape,
} from "#src/services/session/service.ts";
import type { UserRepository } from "#src/services/user/repository.ts";

// ---------------------------------------------------------------------------
// Composite auth layer
//
// All enabled methods run on every request in priority order:
//
//   1. AUTO_LOGIN        — if set, the configured user is always returned;
//                          no headers are inspected and no other method runs.
//   2. Session cookie    — a valid web-UI session (issued after OIDC login)
//                          resolves to its user. DAV clients never send the
//                          cookie, so this is a no-op for them.
//   3. REMOTE_USER_HEADER - the user a trusted proxy names (see
//                          auth/layers/remote-user.ts); off unless configured.
//   4. BASIC_AUTH        - basic auth: Authorization header verified against a
//                          local password or an app-password credential.
//
// The first method that returns Authenticated wins. If none authenticate, the
// composite returns Unauthenticated and the HTTP edge maps to 401.
// ---------------------------------------------------------------------------

/** Everything the composite's three methods need, resolved once at layer build */
interface CompositeDeps {
	readonly db: DbClient;
	readonly crypto: CryptoServiceShape;
	readonly sessions: SessionServiceShape;
	readonly autoLoginEmail: Option.Option<Email>;
	readonly basicAuthEnabled: boolean;
	readonly rateLimitConfig: RateLimitConfig;
	readonly rateLimitState: Ref.Ref<RateLimitState>;
	// Present only when a header is configured and TRUSTED_PROXIES names specific proxies
	readonly remoteUser: Option.Option<RemoteUserConfig>;
}

interface RemoteUserConfig {
	readonly header: string;
	readonly trustedProxies: string;
	readonly autoProvision: boolean;
	readonly emailDomain: string;
	// Serializes provisioning within this process
	readonly lock: Semaphore.Semaphore;
	readonly context: Context.Context<UserRepository | ProvisioningService>;
}

/** Step 3: the user a trusted proxy names in its remote-user header */
const authenticateRemoteUser = Effect.fn("auth.composite.remoteUser")(
	function* (
		config: RemoteUserConfig,
		headers: Headers,
		clientIp: Option.Option<string>,
	) {
		const name = headers.get(config.header)?.trim() ?? "";
		if (name === "" || !isClientTrusted(clientIp, config.trustedProxies)) {
			return Option.none<AuthResult>();
		}
		yield* Effect.annotateCurrentSpan({ "auth.mode": "remote-user" });
		const resolved = yield* Effect.result(
			resolveRemoteUser(name, config).pipe(
				Effect.provideContext(config.context),
			),
		);
		if (Result.isFailure(resolved)) {
			yield* Effect.logWarning("auth.composite: remote user unresolved", {
				cause: resolved.failure,
			});
			return Option.none<AuthResult>();
		}
		return Option.map(
			resolved.success,
			(p): AuthResult => new Authenticated({ principal: p }),
		);
	},
);

/** Step 2: resolve a web-UI session cookie, when the request carries one */
const authenticateSession = Effect.fn("auth.composite.session")(function* (
	deps: CompositeDeps,
	headers: Headers,
) {
	const sessionToken = getCookie(headers, SESSION_COOKIE);
	if (Option.isNone(sessionToken)) {
		return Option.none<AuthResult>();
	}
	const principalOpt = yield* deps.sessions.validate(
		Redacted.make(sessionToken.value),
	);
	if (Option.isNone(principalOpt)) {
		return Option.none<AuthResult>();
	}
	yield* Effect.annotateCurrentSpan({ "auth.mode": "session" });
	return Option.some<AuthResult>(
		new Authenticated({ principal: principalOpt.value }),
	);
});

/**
 * Step 3: Basic auth, rate-limited per client IP.
 *
 * The rate limit only counts requests that actually carry Basic credentials. A
 * credential-less request is a client that hasn't been challenged yet, not a
 * failed attempt — challenge-based clients (browsers, python-caldav, many DAV
 * clients) always probe unauthenticated first, and counting those probes would
 * let such a client lock its own IP out before it ever sends a password.
 */
const authenticateBasicStep = Effect.fn("auth.composite.basic")(function* (
	deps: CompositeDeps,
	headers: Headers,
	clientIp: Option.Option<string>,
) {
	const hasCredentials = Option.isSome(parseBasicAuth(headers));
	const rateLimitKey = Option.getOrElse(clientIp, () => "unknown");
	const now = Temporal.Now.instant();

	if (hasCredentials) {
		const blocked = isRateLimited(
			yield* Ref.get(deps.rateLimitState),
			rateLimitKey,
			now,
			deps.rateLimitConfig,
		);
		if (blocked) {
			yield* Effect.logWarning(
				"auth.composite: rate-limited basic-auth attempt",
				{ clientIp: rateLimitKey },
			);
			return Option.some<AuthResult>(new Unauthenticated());
		}
	}

	const result = yield* authenticateBasic(headers).pipe(
		Effect.provideService(DatabaseClient, deps.db),
		Effect.provideService(CryptoService, deps.crypto),
	);
	if (result._tag === "Authenticated") {
		return Option.some<AuthResult>(result);
	}
	if (hasCredentials) {
		yield* Ref.update(deps.rateLimitState, (state) =>
			recordFailure(state, rateLimitKey, now, deps.rateLimitConfig),
		);
	}
	return Option.none<AuthResult>();
});

/** Run every enabled method in priority order; the first Authenticated wins */
const authenticateComposite = Effect.fn("auth.composite.authenticate")(
	function* (
		deps: CompositeDeps,
		headers: Headers,
		clientIp: Option.Option<string>,
	) {
		yield* Effect.annotateCurrentSpan({ "auth.mode": "composite" });

		// 1. AUTO_LOGIN — short-circuit when configured
		if (Option.isSome(deps.autoLoginEmail)) {
			yield* Effect.logTrace("auth.composite: auto-login");
			const principal = yield* resolveAutoLoginPrincipal(
				deps.db,
				deps.autoLoginEmail,
			);
			return new Authenticated({ principal });
		}

		// 2. Session cookie — only when one is present
		const session = yield* authenticateSession(deps, headers);
		if (Option.isSome(session)) {
			return session.value;
		}

		// 3. A trusted proxy's remote-user header - when configured
		const remote = yield* Option.match(deps.remoteUser, {
			onNone: () => Effect.succeed(Option.none<AuthResult>()),
			onSome: (config) => authenticateRemoteUser(config, headers, clientIp),
		});
		if (Option.isSome(remote)) {
			return remote.value;
		}

		// 4. Basic auth - when enabled
		if (deps.basicAuthEnabled) {
			const basic = yield* authenticateBasicStep(deps, headers, clientIp);
			if (Option.isSome(basic)) {
				return basic.value;
			}
		}

		return new Unauthenticated();
	},
);

export const CompositeAuthLayer = Layer.effect(
	AuthService,
	Effect.gen(function* () {
		const {
			auth: {
				autoLogin,
				basicAuthEnabled,
				authRateLimitMaxAttempts,
				authRateLimitWindowS,
				trustedProxies,
				remoteUserHeader,
				remoteUserAutoProvision,
				remoteUserEmailDomain,
			},
		} = yield* AppConfigService;
		if (Option.isSome(remoteUserHeader) && trustedProxies.trim() === "*") {
			yield* Effect.logWarning(
				"auth: REMOTE_USER_HEADER ignored while TRUSTED_PROXIES is '*'; name the proxy's address",
			);
		}
		const context = yield* Effect.context<
			UserRepository | ProvisioningService
		>();
		const lock = yield* Semaphore.make(1);
		const remoteUser = Option.map(
			Option.filter(remoteUserHeader, () => trustedProxies.trim() !== "*"),
			(header): RemoteUserConfig => ({
				header,
				trustedProxies,
				autoProvision: remoteUserAutoProvision,
				emailDomain: remoteUserEmailDomain,
				lock,
				context,
			}),
		);

		const deps: CompositeDeps = {
			db: yield* DatabaseClient,
			crypto: yield* CryptoService,
			sessions: yield* SessionService,
			autoLoginEmail: Option.map(autoLogin, Email),
			basicAuthEnabled,
			rateLimitConfig: {
				maxAttempts: authRateLimitMaxAttempts,
				windowSeconds: authRateLimitWindowS,
			},
			rateLimitState: yield* Ref.make<RateLimitState>(emptyRateLimitState),
			remoteUser,
		};

		return {
			authenticate: (headers, clientIp) =>
				authenticateComposite(deps, headers, clientIp),
		};
	}),
);
