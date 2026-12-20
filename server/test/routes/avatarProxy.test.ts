import "../setup.js";
import assert from "node:assert";
import { after, afterEach, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { closeTestApp, getTestApp } from "../helpers.js";

const AVATAR_URL = "https://avatars.slack-edge.com/avatar.png";
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

describe("Avatar proxy", () => {
	let app: FastifyInstance;
	const originalFetch = globalThis.fetch;
	let lastInit: RequestInit | undefined;

	function stubUpstream(response: Response) {
		lastInit = undefined;
		globalThis.fetch = (async (_input, init) => {
			lastInit = init;
			return response;
		}) as typeof fetch;
	}

	function get(url: string) {
		return app.inject({
			method: "GET",
			url: `/api/avatars?url=${encodeURIComponent(url)}`,
		});
	}

	before(async () => {
		app = await getTestApp();
	});

	after(async () => {
		await closeTestApp();
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	test("serves an allowlisted raster avatar with hardening headers", async () => {
		stubUpstream(
			new Response(PNG_BYTES, { headers: { "content-type": "image/png" } }),
		);

		const response = await get(AVATAR_URL);

		assert.strictEqual(response.statusCode, 200);
		assert.strictEqual(response.headers["content-type"], "image/png");
		assert.strictEqual(response.headers["x-content-type-options"], "nosniff");
		assert.match(
			String(response.headers["content-security-policy"]),
			/sandbox/,
		);
		assert.strictEqual(lastInit?.redirect, "manual");
		assert.ok(lastInit?.signal, "upstream fetch must have a timeout signal");
	});

	test("rejects hosts outside the allowlist without fetching", async () => {
		stubUpstream(new Response(PNG_BYTES));
		const response = await get("https://evil.example/avatar.png");
		assert.strictEqual(response.statusCode, 400);
		assert.strictEqual(lastInit, undefined);
	});

	test("does not follow upstream redirects", async () => {
		stubUpstream(
			new Response(null, {
				status: 302,
				headers: { location: "https://evil.example/x.png" },
			}),
		);
		const response = await get(AVATAR_URL);
		assert.strictEqual(response.statusCode, 502);
	});

	test("rejects SVG responses", async () => {
		stubUpstream(
			new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }),
		);
		const response = await get(AVATAR_URL);
		assert.strictEqual(response.statusCode, 502);
	});

	test("rejects responses above the size limit", async () => {
		stubUpstream(
			new Response(Buffer.alloc(600 * 1024), {
				headers: { "content-type": "image/png" },
			}),
		);
		const response = await get(AVATAR_URL);
		assert.strictEqual(response.statusCode, 502);
	});

	test("rejects an oversized body that hides its length", async () => {
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(400 * 1024));
				controller.enqueue(new Uint8Array(400 * 1024));
				controller.close();
			},
		});
		stubUpstream(
			new Response(stream, { headers: { "content-type": "image/png" } }),
		);
		const response = await get(AVATAR_URL);
		assert.strictEqual(response.statusCode, 502);
	});
});
