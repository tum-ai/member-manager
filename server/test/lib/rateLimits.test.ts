import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import Fastify, { type FastifyInstance } from "fastify";
import {
	clientRateLimitKey,
	enforceUserRateLimit,
	registerRateLimits,
} from "../../src/lib/rateLimits.js";

describe("clientRateLimitKey", () => {
	test("uses the Vercel forwarded address on Vercel", () => {
		assert.equal(
			clientRateLimitKey(
				{
					ip: "10.0.0.1",
					headers: { "x-vercel-forwarded-for": "203.0.113.7" },
				},
				true,
			),
			"203.0.113.7",
		);
	});

	test("ignores caller-controlled forwarding headers", () => {
		assert.equal(
			clientRateLimitKey(
				{ ip: "10.0.0.1", headers: { "x-forwarded-for": "1.2.3.4" } },
				true,
			),
			"10.0.0.1",
		);
		assert.equal(
			clientRateLimitKey(
				{
					ip: "10.0.0.1",
					headers: { "x-vercel-forwarded-for": "1.2.3.4" },
				},
				false,
			),
			"10.0.0.1",
		);
	});
});

describe("rate limits in production mode", () => {
	let app: FastifyInstance;

	beforeEach(async () => {
		process.env.VERCEL = "1";
		app = Fastify();
		await registerRateLimits(app, {
			isProduction: true,
			globalMax: 3,
			userMax: 2,
		});
		app.get("/open", async () => ({ ok: true }));
		app.get(
			"/member",
			{
				preHandler: async (request, reply) => {
					const id = String(request.headers["x-test-user"]);
					(request as unknown as { user: { id: string } }).user = { id };
					await enforceUserRateLimit(request, reply);
				},
			},
			async () => ({ ok: true }),
		);
		await app.ready();
	});

	afterEach(async () => {
		delete process.env.VERCEL;
		await app.close();
	});

	function call(url: string, headers: Record<string, string>) {
		return app.inject({ method: "GET", url, headers });
	}

	test("counts each forwarded client separately", async () => {
		const a = { "x-vercel-forwarded-for": "198.51.100.1" };
		const b = { "x-vercel-forwarded-for": "198.51.100.2" };
		for (let i = 0; i < 3; i++) {
			assert.equal((await call("/open", a)).statusCode, 200);
		}
		const blocked = await call("/open", a);
		assert.equal(blocked.statusCode, 429);
		assert.equal((await call("/open", b)).statusCode, 200);
	});

	test("cannot be reset by a spoofed x-forwarded-for", async () => {
		const real = { "x-vercel-forwarded-for": "198.51.100.1" };
		for (let i = 0; i < 3; i++) {
			await call("/open", { ...real, "x-forwarded-for": `9.9.9.${i}` });
		}
		const response = await call("/open", {
			...real,
			"x-forwarded-for": "8.8.8.8",
		});
		assert.equal(response.statusCode, 429);
	});

	test("limits each member separately, even behind one address", async () => {
		const ip = { "x-vercel-forwarded-for": "198.51.100.9" };
		const heavy = { ...ip, "x-test-user": "user-1" };
		assert.equal((await call("/member", heavy)).statusCode, 200);
		assert.equal((await call("/member", heavy)).statusCode, 200);
		const refused = await call("/member", heavy);
		assert.equal(refused.statusCode, 429);
		assert.ok(refused.headers["retry-after"]);
	});
});
