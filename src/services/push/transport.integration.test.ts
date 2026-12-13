// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createServer } from "node:http";
import { Effect, Layer, ManagedRuntime } from "effect";
import { describe, expect, it } from "vitest";
import { AppConfigService, type AppConfigType } from "#src/config.ts";
import { allocBytes } from "#src/data/bytes.ts";
import { NetworkGuardServiceLive } from "#src/platform/network-guard.ts";
import {
	type DeliveryOutcome,
	PushTransport,
	PushTransportLive,
} from "#src/services/push/delivery.ts";
import { makeTestConfig } from "#src/testing/config.ts";

// ---------------------------------------------------------------------------
// The live transport against a real socket. The push resource itself must be
// https (RFC 8030 section 8), which parsePushResourceUrl and a CHECK
// constraint both enforce; the transport is handed an already-validated URL,
// so a plain-HTTP loopback server exercises the same code path here.
// ---------------------------------------------------------------------------

interface Stub {
	readonly url: (path?: string) => URL;
	readonly close: () => Promise<void>;
	readonly requests: Array<string>;
}

const startStub = async (
	respond: (req: Request) => Response | Promise<Response>,
): Promise<Stub> => {
	const requests: Array<string> = [];
	const server = createServer(async (incoming, outgoing) => {
		const req = new Request(`http://127.0.0.1${incoming.url ?? "/"}`, {
			method: incoming.method ?? "GET",
		});
		requests.push(new URL(req.url).pathname);
		const res = await respond(req);
		outgoing.writeHead(res.status, Object.fromEntries(res.headers));
		outgoing.end();
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	const address = server.address();
	const port =
		typeof address === "object" && address !== null ? address.port : 0;
	return {
		url: (path = "/endpoint") => new URL(`http://127.0.0.1:${port}${path}`),
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
		requests,
	};
};

const configWith = (overrides: Partial<AppConfigType["push"]>) => {
	const base = makeTestConfig();
	return Layer.succeed(AppConfigService, {
		...base,
		push: { ...base.push, ...overrides },
	});
};

const send = async (
	endpoint: URL,
	overrides: Partial<AppConfigType["push"]> = {
		allowedPrivateHosts: ["127.0.0.1"],
	},
): Promise<DeliveryOutcome | { readonly kind: "error" }> => {
	const runtime = ManagedRuntime.make(
		PushTransportLive.pipe(
			Layer.provide(
				Layer.mergeAll(configWith(overrides), NetworkGuardServiceLive),
			),
		),
	);
	try {
		return await runtime.runPromise(
			Effect.flatMap(PushTransport, (transport) =>
				transport.send(endpoint, new Headers(), allocBytes(8)),
			).pipe(
				Effect.catchCause(() => Effect.succeed({ kind: "error" } as const)),
			),
		);
	} finally {
		await runtime.dispose();
	}
};

describe("PushTransportLive", () => {
	it("treats a 2xx as delivered", async () => {
		const stub = await startStub(() => new Response(null, { status: 201 }));
		try {
			expect(await send(stub.url())).toEqual({ kind: "delivered" });
		} finally {
			await stub.close();
		}
	});

	it("treats 404 and 410 as a dead endpoint", async () => {
		// Draft section 4.4: the push service is telling us the subscription
		// is gone, so it is removed rather than retried
		for (const status of [404, 410]) {
			const stub = await startStub(() => new Response(null, { status }));
			try {
				expect(await send(stub.url())).toEqual({ kind: "gone", status });
			} finally {
				await stub.close();
			}
		}
	});

	it("treats throttling and server errors as retryable", async () => {
		for (const status of [429, 500, 503]) {
			const stub = await startStub(() => new Response(null, { status }));
			try {
				const outcome = await send(stub.url());
				expect(outcome.kind).toBe("retry");
			} finally {
				await stub.close();
			}
		}
	});

	it("refuses a loopback endpoint that is not allow-listed", async () => {
		// The default SSRF posture: a client-supplied URL must not reach a
		// private address unless an operator opted in
		const stub = await startStub(() => new Response(null, { status: 201 }));
		try {
			expect(await send(stub.url(), { allowedPrivateHosts: [] })).toEqual({
				kind: "error",
			});
			expect(stub.requests).toEqual([]);
		} finally {
			await stub.close();
		}
	});

	it("gives up on a push service that answers too late", async () => {
		// The server does answer, just well past the budget. A handler that
		// never resolves would wedge the runner's shutdown instead of
		// exercising the timeout.
		const respondAfterMs = 1500;
		const stub = await startStub(
			() =>
				new Promise<Response>((resolve) => {
					setTimeout(
						() => resolve(new Response(null, { status: 201 })),
						respondAfterMs,
					);
				}),
		);
		try {
			expect(
				await send(stub.url(), {
					allowedPrivateHosts: ["127.0.0.1"],
					deliveryTimeoutMs: 100,
				}),
			).toEqual({ kind: "error" });
		} finally {
			await stub.close();
		}
	});
	it("refuses to follow a redirect that leaves TLS", async () => {
		// RFC 8030 section 8 requires TLS for every Web Push exchange, so a
		// push service cannot bounce a notification onto plain HTTP
		const stub = await startStub(
			(req) =>
				new Response(null, {
					status: 302,
					headers: { Location: `${new URL(req.url).pathname}-moved` },
				}),
		);
		try {
			const outcome = await send(stub.url(), {
				allowedPrivateHosts: ["127.0.0.1"],
				maxRedirects: 3,
			});
			expect(outcome.kind).toBe("retry");
			// Refused at the first hop, without a second connection
			expect(stub.requests).toEqual(["/endpoint"]);
		} finally {
			await stub.close();
		}
	});
});
