// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, ManagedRuntime, Redacted } from "effect";
import { UserId } from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import { Email } from "#src/domain/types/strings.ts";
import {
	GROUPS_VIRTUAL_RESOURCE_ID,
	USERS_VIRTUAL_RESOURCE_ID,
} from "#src/domain/virtual-resources.ts";
import { handleRequest } from "#src/http/router.ts";
import { AclRepository } from "#src/services/acl/index.ts";
import { ProvisioningService } from "#src/services/provisioning/index.ts";
import { UserService } from "#src/services/user/index.ts";
import { makeScriptRunnerLayer } from "./layer.ts";
import type {
	ScriptOptions,
	ScriptStep,
	ScriptStepOrFactory,
	ScriptStepResult,
	ScriptUser,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Default test user — used when ScriptOptions.users is not specified
// ---------------------------------------------------------------------------

const DEFAULT_USER: ScriptUser = {
	id: "test",
	email: "test@example.com",
	slug: "test",
};

// ---------------------------------------------------------------------------
// Mock client address
//
// handleRequest takes the resolved client IP. undefined makes the auth layer
// receive Option.none() for clientIp, which is valid (trusted-proxy checks are
// skipped for basic auth anyway).
// ---------------------------------------------------------------------------

export const mockClientAddress: string | undefined = undefined;

// ---------------------------------------------------------------------------
// provisionUsers — set up users in a fresh DB before running steps
//
// For each user:
//  1. provisionUser creates the user row, principal, default calendar,
//     and address book (idempotent operation, but DB is fresh per script).
//  2. addCredential registers a "local" Basic auth credential.
//     The password stored is `test:<user.id>` (TestCryptoLayer format), so
//     when BasicAuthLayer verifies `password=id` it succeeds.
// ---------------------------------------------------------------------------

const provisionUsers = (
	users: ReadonlyArray<ScriptUser>,
): Effect.Effect<
	ReadonlyMap<string, ScriptUser>,
	never,
	ProvisioningService | UserService | AclRepository
> =>
	Effect.gen(function* () {
		const provisioningSvc = yield* ProvisioningService;
		const userSvc = yield* UserService;
		const aclRepo = yield* AclRepository;

		for (const scriptUser of users) {
			const localPart = scriptUser.email.split("@")[0] ?? scriptUser.id;
			const provisioned = yield* provisioningSvc
				.provisionUser({
					email: Email(scriptUser.email),
					name: scriptUser.name ?? localPart,
					slug: Slug(scriptUser.slug),
				})
				.pipe(Effect.orDie);

			yield* userSvc
				.addCredential(UserId(provisioned.user.user.id), {
					source: "local",
					authId: scriptUser.email,
					password: Redacted.make(scriptUser.id),
				})
				.pipe(Effect.orDie);

			// Grant admin users DAV:all on the virtual resources so they can
			// access the /dav/users/ and /dav/groups/ admin API endpoints.
			if (scriptUser.admin === true) {
				const principalId = provisioned.user.principal.id;
				for (const resourceId of [
					USERS_VIRTUAL_RESOURCE_ID,
					GROUPS_VIRTUAL_RESOURCE_ID,
				]) {
					yield* aclRepo
						.grantAce({
							resourceType: "virtual",
							resourceId,
							principalType: "principal",
							principalId,
							privilege: "DAV:all",
							grantDeny: "grant",
							protected: false,
							ordinal: 0,
						})
						.pipe(Effect.orDie);
				}
			}
		}

		return new Map(users.map((u) => [u.id, u]));
	});

// ---------------------------------------------------------------------------
// buildRequest — construct a Request from a step definition
// ---------------------------------------------------------------------------

const buildRequest = (
	step: ScriptStep,
	userMap: ReadonlyMap<string, ScriptUser>,
): Request => {
	const headers = new Headers(step.headers ?? {});

	if (step.as !== undefined) {
		const user = userMap.get(step.as);
		if (!user) {
			throw new Error(
				`Script step "${step.name ?? step.path}" references unknown user id "${step.as}". ` +
					`Available user ids: ${[...userMap.keys()].join(", ")}`,
			);
		}
		headers.set("Authorization", `Basic ${btoa(`${user.email}:${user.id}`)}`);
	}

	return new Request(`http://localhost${step.path}`, {
		method: step.method,
		headers,
		body: step.body ?? null,
	});
};

// ---------------------------------------------------------------------------
// checkExpectations — compare response against step.expect
// ---------------------------------------------------------------------------

/** A string rendered with quotes and escapes, for a readable failure message */
const quoted = (value: string): string =>
	`"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"').replace(/\n/gu, "\\n")}"`;

const checkExpectations = (
	step: ScriptStep,
	status: number,
	body: string,
): ReadonlyArray<string> => {
	const failures: Array<string> = [];
	const expect = step.expect;

	if (!expect) {
		return failures;
	}

	if (expect.status !== undefined && status !== expect.status) {
		failures.push(`expected status ${expect.status}, got ${status}`);
	}

	const contains: ReadonlyArray<string> =
		expect.bodyContains === undefined
			? []
			: typeof expect.bodyContains === "string"
				? [expect.bodyContains]
				: expect.bodyContains;

	for (const substr of contains) {
		if (!body.includes(substr)) {
			failures.push(
				`expected body to contain ${quoted(substr)}, got ${quoted(body)}`,
			);
		}
	}

	const notContains: ReadonlyArray<string> =
		expect.bodyNotContains === undefined
			? []
			: typeof expect.bodyNotContains === "string"
				? [expect.bodyNotContains]
				: expect.bodyNotContains;

	for (const substr of notContains) {
		if (body.includes(substr)) {
			failures.push(
				`expected body NOT to contain ${quoted(substr)}, got ${quoted(body)}`,
			);
		}
	}

	return failures;
};

// ---------------------------------------------------------------------------
// runScript — execute a sequence of DAV actions against handleRequest
//
// Each call gets a fresh PGlite database clone. Steps within a script share
// the same database, so earlier steps' side effects are visible to later ones.
//
// Returns one ScriptStepResult per step. Check result.failures for assertion
// outcomes; an empty array means the step passed all expectations.
//
// @example
// const results = await runScript([
//   { method: "MKCOL", path: "/dav/principals/test/cal/my-cal/",
//     as: "test", expect: { status: 201 } },
//   { method: "PROPFIND", path: "/dav/principals/test/cal/my-cal/",
//     as: "test", headers: { Depth: "0" }, body: propfindBody,
//     expect: { status: 207, bodyContains: "<D:multistatus" } },
// ])
// for (const result of results) {
//   expect(result.failures, result.step.name).toEqual([])
// }
// ---------------------------------------------------------------------------

export const runScript = async (
	steps: ReadonlyArray<ScriptStepOrFactory>,
	options?: ScriptOptions,
): Promise<ReadonlyArray<ScriptStepResult>> => {
	const users = options?.users ?? [DEFAULT_USER];
	const runtime = ManagedRuntime.make(makeScriptRunnerLayer());

	try {
		// Provision users — this runs as a single Effect so errors surface early
		const userMap = await runtime.runPromise(provisionUsers(users));

		const results: Array<ScriptStepResult> = [];

		for (const stepOrFactory of steps) {
			// Resolve lazy factory steps using accumulated results so far
			const step =
				typeof stepOrFactory === "function"
					? stepOrFactory(results)
					: stepOrFactory;

			const req = buildRequest(step, userMap);
			// biome-ignore lint/performance/noAwaitInLoops: each step may depend on what the previous one created
			const response = await runtime.runPromise(
				handleRequest(req, mockClientAddress),
			);
			const body = await response.text();
			const failures = checkExpectations(step, response.status, body);

			// Capture response headers as a plain record
			const headers: Record<string, string> = {};
			response.headers.forEach((value, key) => {
				headers[key] = value;
			});

			results.push({ step, status: response.status, body, headers, failures });
		}

		return results;
	} finally {
		await runtime.dispose();
	}
};

/** Every expectation the steps failed, each prefixed with its step's name; empty when all passed */
export const stepFailures = (
	results: ReadonlyArray<{
		readonly failures: ReadonlyArray<string>;
		readonly step: { readonly name?: string };
	}>,
): ReadonlyArray<string> =>
	results.flatMap((result) =>
		result.failures.map(
			(failure) => `${result.step.name ?? "step"}: ${failure}`,
		),
	);
