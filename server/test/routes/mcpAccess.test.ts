import "../setup.js";
import assert from "node:assert";
import { after, before, beforeEach, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import {
	authHeaders,
	closeTestApp,
	getTestApp,
	resetDatabase,
	testTokens,
	testUserIds,
} from "../helpers.js";
import { mockDatabase, mockSupabaseErrors } from "../mocks/supabase.js";

function storeAccess(overrides: Record<string, unknown> = {}): void {
	mockDatabase.mcp_access.push({
		user_id: testUserIds.user,
		status: "pending",
		role: null,
		areas: ["main"],
		requested_at: "2026-11-02T10:00:00Z",
		decided_at: null,
		decided_by: null,
		decision_note: null,
		last_seen_at: "2026-11-02T10:00:00Z",
		last_client_id: "client-1",
		last_client_name: "Claude Code",
		...overrides,
	});
}

const storedRow = (userId = testUserIds.user) =>
	mockDatabase.mcp_access.find((row) => row.user_id === userId);

describe("nomcp access routes", () => {
	let app: FastifyInstance;

	before(async () => {
		app = await getTestApp();
	});

	after(async () => {
		await closeTestApp();
	});

	beforeEach(() => {
		resetDatabase();
	});

	const list = (token?: string) =>
		app.inject({
			method: "GET",
			url: "/api/admin/mcp-access",
			headers: token ? authHeaders(token) : {},
		});

	const decide = (body: unknown, token = testTokens.admin) =>
		app.inject({
			method: "PATCH",
			url: `/api/admin/mcp-access/${testUserIds.user}`,
			headers: authHeaders(token),
			payload: body as Record<string, unknown>,
		});

	describe("GET /api/admin/mcp-access", () => {
		test("lists requests with the member and the deciding admin", async () => {
			storeAccess({
				status: "approved",
				role: "reader",
				areas: ["dev", "main"],
				decided_at: "2026-11-02T11:00:00Z",
				decided_by: testUserIds.admin,
			});

			const response = await list(testTokens.admin);

			assert.strictEqual(response.statusCode, 200);
			assert.deepStrictEqual(JSON.parse(response.payload), [
				{
					user_id: testUserIds.user,
					name: "Test User",
					department: "Software Development",
					member_status: "active",
					status: "approved",
					role: "reader",
					areas: ["main", "dev"],
					requested_at: "2026-11-02T10:00:00Z",
					decided_at: "2026-11-02T11:00:00Z",
					decided_by: testUserIds.admin,
					decided_by_name: "Admin User",
					decision_note: null,
					last_seen_at: "2026-11-02T10:00:00Z",
					last_client_id: "client-1",
					last_client_name: "Claude Code",
				},
			]);
		});

		test("names a request whose member row is gone", async () => {
			storeAccess({ user_id: "gone-user" });

			const [entry] = JSON.parse((await list(testTokens.admin)).payload);

			assert.strictEqual(entry.name, "Unknown member");
			assert.strictEqual(entry.department, null);
		});

		test("is for admins only", async () => {
			assert.strictEqual((await list()).statusCode, 401);
			assert.strictEqual((await list(testTokens.user)).statusCode, 403);
		});

		test("reports a database failure", async () => {
			mockSupabaseErrors.tables.mcp_access = { message: "boom" };
			try {
				assert.strictEqual((await list(testTokens.admin)).statusCode, 500);
			} finally {
				delete mockSupabaseErrors.tables.mcp_access;
			}
		});
	});

	describe("PATCH /api/admin/mcp-access/:userId", () => {
		test("approves a pending request with a role", async () => {
			storeAccess();

			const response = await decide({ action: "approve", role: "editor" });

			assert.strictEqual(response.statusCode, 200);
			const entry = JSON.parse(response.payload);
			assert.strictEqual(entry.status, "approved");
			assert.strictEqual(entry.role, "editor");
			assert.deepStrictEqual(entry.areas, ["main"]);
			assert.strictEqual(entry.decided_by, testUserIds.admin);
			assert.strictEqual(entry.decided_by_name, "Admin User");
			assert.ok(entry.decided_at);
			assert.strictEqual(storedRow()?.status, "approved");
			assert.deepStrictEqual(storedRow()?.areas, ["main"]);
		});

		test("approves for Main only unless other areas are picked", async () => {
			storeAccess({ areas: ["main", "dev"] });

			const response = await decide({ action: "approve", role: "reader" });

			assert.strictEqual(response.statusCode, 200);
			assert.deepStrictEqual(JSON.parse(response.payload).areas, ["main"]);
			assert.deepStrictEqual(storedRow()?.areas, ["main"]);
		});

		test("approves for the picked areas, in canonical order", async () => {
			storeAccess();

			const response = await decide({
				action: "approve",
				role: "editor",
				areas: ["dev", "main"],
			});

			assert.strictEqual(response.statusCode, 200);
			assert.deepStrictEqual(JSON.parse(response.payload).areas, [
				"main",
				"dev",
			]);
			assert.deepStrictEqual(storedRow()?.areas, ["main", "dev"]);
		});

		test("changes an approved member's role", async () => {
			storeAccess({ status: "approved", role: "editor", areas: ["dev"] });

			const response = await decide({ action: "set_role", role: "reader" });

			assert.strictEqual(response.statusCode, 200);
			assert.strictEqual(storedRow()?.role, "reader");
			assert.deepStrictEqual(storedRow()?.areas, ["dev"]);
		});

		test("changes an approved member's areas and nothing else", async () => {
			storeAccess({
				status: "approved",
				role: "reader",
				areas: ["main"],
				decision_note: "kept",
			});

			const response = await decide({ action: "set_areas", areas: ["dev"] });

			assert.strictEqual(response.statusCode, 200);
			const entry = JSON.parse(response.payload);
			assert.deepStrictEqual(entry.areas, ["dev"]);
			assert.strictEqual(entry.decided_by, testUserIds.admin);
			assert.ok(entry.decided_at);
			assert.deepStrictEqual(
				{
					status: storedRow()?.status,
					role: storedRow()?.role,
					areas: storedRow()?.areas,
					note: storedRow()?.decision_note,
				},
				{ status: "approved", role: "reader", areas: ["dev"], note: "kept" },
			);
		});

		test("resets the areas to Main when access is revoked", async () => {
			storeAccess({
				status: "approved",
				role: "editor",
				areas: ["main", "dev"],
			});

			assert.strictEqual((await decide({ action: "revoke" })).statusCode, 200);

			assert.strictEqual(storedRow()?.status, "denied");
			assert.deepStrictEqual(storedRow()?.areas, ["main"]);
		});

		test("denies a pending request with a note", async () => {
			storeAccess();

			const response = await decide({ action: "deny", note: " Not yet " });

			assert.strictEqual(response.statusCode, 200);
			assert.deepStrictEqual(
				{
					status: storedRow()?.status,
					role: storedRow()?.role,
					note: storedRow()?.decision_note,
				},
				{ status: "denied", role: null, note: "Not yet" },
			);
		});

		test("revokes an approved member, and approves them again later", async () => {
			storeAccess({ status: "approved", role: "editor" });

			const revoked = await decide({ action: "revoke" });
			assert.strictEqual(revoked.statusCode, 200);
			assert.strictEqual(storedRow()?.status, "denied");
			assert.strictEqual(storedRow()?.role, null);

			const approved = await decide({ action: "approve", role: "reader" });
			assert.strictEqual(approved.statusCode, 200);
			assert.strictEqual(storedRow()?.status, "approved");
			assert.strictEqual(storedRow()?.role, "reader");
			assert.strictEqual(storedRow()?.decision_note, null);
		});

		test("refuses a decision that doesn't fit the current status", async () => {
			for (const [status, body] of [
				["approved", { action: "approve", role: "editor" }],
				["approved", { action: "deny" }],
				["pending", { action: "revoke" }],
				["pending", { action: "set_role", role: "reader" }],
				["pending", { action: "set_areas", areas: ["dev"] }],
				["denied", { action: "set_areas", areas: ["main", "dev"] }],
				["denied", { action: "deny" }],
			] as const) {
				resetDatabase();
				storeAccess({
					status,
					role: status === "approved" ? "editor" : null,
				});
				const response = await decide(body);
				assert.strictEqual(
					response.statusCode,
					409,
					`${status} ${body.action}`,
				);
				assert.strictEqual(storedRow()?.status, status);
				assert.deepStrictEqual(storedRow()?.areas, ["main"]);
			}
		});

		test("rejects an invalid decision", async () => {
			storeAccess();

			for (const body of [
				{ action: "approve" },
				{ action: "approve", role: "admin" },
				{ action: "delete" },
				{ action: "deny", note: "x".repeat(501) },
				{ action: "approve", role: "editor", areas: [] },
				{ action: "approve", role: "editor", areas: ["finance"] },
			]) {
				assert.strictEqual((await decide(body)).statusCode, 400);
			}
			assert.strictEqual(storedRow()?.status, "pending");
		});

		test("rejects invalid areas for an approved member", async () => {
			storeAccess({ status: "approved", role: "editor", areas: ["main"] });

			for (const body of [
				{ action: "set_areas" },
				{ action: "set_areas", areas: [] },
				{ action: "set_areas", areas: ["main", "secret"] },
				{ action: "set_areas", areas: "dev" },
			]) {
				const response = await decide(body);
				assert.strictEqual(response.statusCode, 400, JSON.stringify(body));
			}
			assert.deepStrictEqual(storedRow()?.areas, ["main"]);
		});

		test("404s for a member without a request", async () => {
			const response = await decide({ action: "approve", role: "reader" });
			assert.strictEqual(response.statusCode, 404);
		});

		test("is for admins only", async () => {
			storeAccess();

			const response = await decide(
				{ action: "approve", role: "editor" },
				testTokens.user,
			);

			assert.strictEqual(response.statusCode, 403);
			assert.strictEqual(storedRow()?.status, "pending");
		});
	});

	describe("GET /api/mcp-access/me", () => {
		const me = (token: string) =>
			app.inject({
				method: "GET",
				url: "/api/mcp-access/me",
				headers: authHeaders(token),
			});

		test("says when the member hasn't asked yet", async () => {
			const response = await me(testTokens.user);

			assert.strictEqual(response.statusCode, 200);
			assert.deepStrictEqual(JSON.parse(response.payload), {
				status: "none",
				role: null,
				areas: [],
			});
		});

		test("returns the member's own status, role and areas, nothing else", async () => {
			storeAccess({
				status: "approved",
				role: "editor",
				areas: ["dev", "main"],
				decision_note: "admin only",
			});
			storeAccess({
				user_id: testUserIds.admin,
				status: "denied",
				areas: ["main", "dev"],
			});

			assert.deepStrictEqual(JSON.parse((await me(testTokens.user)).payload), {
				status: "approved",
				role: "editor",
				areas: ["main", "dev"],
			});
			assert.deepStrictEqual(JSON.parse((await me(testTokens.admin)).payload), {
				status: "denied",
				role: null,
				areas: [],
			});
		});

		test("shows no areas while a request is pending", async () => {
			storeAccess({ areas: ["main"] });

			assert.deepStrictEqual(JSON.parse((await me(testTokens.user)).payload), {
				status: "pending",
				role: null,
				areas: [],
			});
		});

		test("needs a session", async () => {
			const response = await app.inject({
				method: "GET",
				url: "/api/mcp-access/me",
			});
			assert.strictEqual(response.statusCode, 401);
		});
	});
});
