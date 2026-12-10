// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
	Effect,
	Layer,
	ManagedRuntime,
	Option,
	Redacted,
	References,
} from "effect";
import { CompositeAuthLayer } from "#src/auth/layers/composite.ts";
import { AuthService } from "#src/auth/service.ts";
import { AppConfigService } from "#src/config.ts";
import { UserId } from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email } from "#src/domain/types/strings.ts";
import { CryptoServiceLive } from "#src/platform/crypto.ts";
import { AppPasswordRepositoryLive } from "#src/services/app-password/repository.live.ts";
import { AppPasswordServiceLive } from "#src/services/app-password/service.live.ts";
import { AppPasswordService } from "#src/services/app-password/service.ts";
import { ProvisioningDomainLayer } from "#src/services/provisioning/index.ts";
import { SessionService } from "#src/services/session/service.ts";
import { UserDomainLayer } from "#src/services/user/index.ts";
import { UserRepositoryLive } from "#src/services/user/repository.live.ts";
import { UserRepository } from "#src/services/user/repository.ts";
import { makeTestConfig, testAppConfig } from "#src/testing/config.ts";
import { makePgliteDatabaseLayer } from "#src/testing/pglite.ts";

// ---------------------------------------------------------------------------
// Integration: CompositeAuthLayer failed-attempt rate limiting.
//
// The rate limiter must only count requests that actually carry Basic
// credentials. Challenge-based clients (browsers, python-caldav, many DAV
// clients) always send an unauthenticated probe before retrying with a
// password; those probes must never accumulate toward the limit, or such a
// client locks its own IP out before it ever authenticates.
// ---------------------------------------------------------------------------

const MAX_ATTEMPTS = 3;

const basicHeaders = (username: string, password: string): Headers => {
	const h = new Headers();
	h.set("Authorization", `Basic ${btoa(`${username}:${password}`)}`);
	return h;
};

// A stub session layer: the composite only calls `validate`, and only when a
// session cookie is present. These tests never send one, so None suffices.
const StubSessionLayer = Layer.succeed(SessionService, {
	create: () => Effect.die("not used"),
	validate: () => Effect.succeed(Option.none()),
	revoke: () => Effect.void,
});

const makeLayer = (auth: Partial<typeof testAppConfig.auth> = {}) => {
	const config = makeTestConfig({
		auth: {
			...testAppConfig.auth,
			authRateLimitMaxAttempts: MAX_ATTEMPTS,
			...auth,
		},
	});
	const configLayer = Layer.succeed(AppConfigService, config);
	const infra = Layer.mergeAll(
		makePgliteDatabaseLayer(),
		CryptoServiceLive,
		configLayer,
	);
	const appPasswordRepo = AppPasswordRepositoryLive.pipe(Layer.provide(infra));
	const appPasswords = AppPasswordServiceLive.pipe(
		Layer.provide(Layer.mergeAll(infra, appPasswordRepo)),
	);
	const users = UserDomainLayer.pipe(Layer.provide(infra));
	const provisioning = ProvisioningDomainLayer.pipe(Layer.provide(infra));
	const authLayer = CompositeAuthLayer.pipe(
		Layer.provide(Layer.mergeAll(infra, StubSessionLayer, users, provisioning)),
	);
	return Layer.mergeAll(
		infra,
		authLayer,
		UserRepositoryLive.pipe(Layer.provide(infra)),
		appPasswords,
	);
};

// Provisions a user with a working app password and returns its credentials.
const provisionAppPassword = Effect.fn("test.provisionAppPassword")(
	function* () {
		const users = yield* UserRepository;
		const created = yield* users.create({
			slug: Slug("dave"),
			email: Email("dave@example.com"),
			credentials: [],
		});
		const appPasswords = yield* AppPasswordService;
		const generated = yield* appPasswords.generate({
			userId: UserId(created.user.id),
			label: Option.some("phone"),
		});
		return {
			username: generated.username,
			secret: Redacted.value(generated.password),
		};
	},
);

describe("CompositeAuthLayer rate limiting (integration)", () => {
	it("does not count credential-less probes toward the rate limit", async () => {
		const clientIp = Option.some("203.0.113.7");
		const runtime = ManagedRuntime.make(makeLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const { username, secret } = yield* provisionAppPassword();
					const auth = yield* AuthService;

					// Far more unauthenticated probes than the limit — a challenge-based
					// client hammering the endpoint before it has been challenged.
					for (let i = 0; i < MAX_ATTEMPTS * 3; i++) {
						const probe = yield* auth.authenticate(new Headers(), clientIp);
						expect(probe._tag).toBe("Unauthenticated");
					}

					// The valid credential must still authenticate from the same IP.
					return yield* auth.authenticate(
						basicHeaders(username, secret),
						clientIp,
					);
				}).pipe(
					Effect.orDie,
					Effect.provideService(References.MinimumLogLevel, "None"),
				),
			);
			expect(result._tag).toBe("Authenticated");
		} finally {
			await runtime.dispose();
		}
	});

	it("locks out an IP after too many wrong-password attempts", async () => {
		const clientIp = Option.some("203.0.113.99");
		const runtime = ManagedRuntime.make(makeLayer());
		try {
			const result = await runtime.runPromise(
				Effect.gen(function* () {
					const { username, secret } = yield* provisionAppPassword();
					const auth = yield* AuthService;

					// Exhaust the limit with genuine wrong-password attempts.
					for (let i = 0; i < MAX_ATTEMPTS; i++) {
						const bad = yield* auth.authenticate(
							basicHeaders(username, "wrong-password"),
							clientIp,
						);
						expect(bad._tag).toBe("Unauthenticated");
					}

					// Even the correct password is now rejected without being checked.
					return yield* auth.authenticate(
						basicHeaders(username, secret),
						clientIp,
					);
				}).pipe(
					Effect.orDie,
					Effect.provideService(References.MinimumLogLevel, "None"),
				),
			);
			expect(result._tag).toBe("Unauthenticated");
		} finally {
			await runtime.dispose();
		}
	});
});

describe("CompositeAuthLayer remote-user header (integration)", () => {
	const proxyIp = Option.some("10.0.0.5");
	const asserted = (name: string) => new Headers({ "X-Remote-User": name });
	const remoteUser = {
		remoteUserHeader: Option.some("X-Remote-User"),
		remoteUserAutoProvision: true,
		trustedProxies: "10.0.0.5",
	};

	const authenticate = async (
		layer: ReturnType<typeof makeLayer>,
		steps: ReadonlyArray<{ name: string; ip: Option.Option<string> }>,
	) => {
		const runtime = ManagedRuntime.make(layer);
		try {
			return await runtime.runPromise(
				Effect.gen(function* () {
					const auth = yield* AuthService;
					const out: Array<string> = [];
					for (const step of steps) {
						const r = yield* auth.authenticate(asserted(step.name), step.ip);
						out.push(
							r._tag === "Authenticated" ? r.principal.principalId : r._tag,
						);
					}
					return out;
				}).pipe(
					Effect.orDie,
					Effect.provideService(References.MinimumLogLevel, "None"),
				),
			);
		} finally {
			await runtime.dispose();
		}
	};

	it("provisions the user a trusted proxy names, then keeps resolving to them", async () => {
		const [first, second] = await authenticate(makeLayer(remoteUser), [
			{ name: "0b7c9a7e-uuid", ip: proxyIp },
			{ name: "0b7c9a7e-uuid", ip: proxyIp },
		]);
		expect(first).not.toBe("Unauthenticated");
		expect(second).toBe(first);
	});

	it("ignores the header from a client that is not the proxy", async () => {
		const [result] = await authenticate(makeLayer(remoteUser), [
			{ name: "someone", ip: Option.some("203.0.113.9") },
		]);
		expect(result).toBe("Unauthenticated");
	});

	it("stays off while every client is trusted", async () => {
		const [result] = await authenticate(
			makeLayer({ ...remoteUser, trustedProxies: "*" }),
			[{ name: "someone", ip: proxyIp }],
		);
		expect(result).toBe("Unauthenticated");
	});

	it("does not provision unless asked to", async () => {
		const [result] = await authenticate(
			makeLayer({ ...remoteUser, remoteUserAutoProvision: false }),
			[{ name: "someone", ip: proxyIp }],
		);
		expect(result).toBe("Unauthenticated");
	});
});
