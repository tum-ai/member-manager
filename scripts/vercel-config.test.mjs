import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("vercel rewrites API routes before falling back to the SPA entry", () => {
	const config = JSON.parse(readFileSync("vercel.json", "utf8"));

	assert.deepEqual(config.rewrites[0], {
		source: "/api/:path*",
		destination: "/api/[...path]",
	});
	assert.deepEqual(config.rewrites[1], {
		source: "/:path((?!api/).*)",
		destination: "/",
	});
});

test("vercel serves the SPA with security headers", () => {
	const config = JSON.parse(readFileSync("vercel.json", "utf8"));
	const block = config.headers.find(
		(entry) => entry.source === "/((?!api/).*)",
	);
	assert.ok(block, "missing header block for non-API paths");
	const headers = Object.fromEntries(
		block.headers.map((header) => [header.key, header.value]),
	);

	assert.match(headers["Strict-Transport-Security"], /max-age=\d{7,}/);
	assert.equal(headers["X-Content-Type-Options"], "nosniff");
	assert.equal(headers["X-Frame-Options"], "SAMEORIGIN");
	assert.ok(headers["Referrer-Policy"]);
	assert.ok(headers["Permissions-Policy"]);

	const csp =
		headers["Content-Security-Policy"] ??
		headers["Content-Security-Policy-Report-Only"];
	assert.ok(csp, "missing Content-Security-Policy");
	assert.match(csp, /default-src 'self'/);
	assert.match(csp, /object-src 'none'/);
	assert.match(csp, /frame-ancestors 'self'/);
	assert.doesNotMatch(csp, /script-src[^;]*'unsafe-(inline|eval)'/);
});
