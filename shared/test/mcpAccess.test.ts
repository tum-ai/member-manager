import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	MCP_ACCESS_ACTION_FROM,
	MCP_ACCESS_AREAS,
	MCP_ACCESS_NOTE_MAX_LENGTH,
	mcpAccessDecisionSchema,
	normalizeMcpAccessAreas,
} from "../dist/index.js";

describe("mcpAccessDecisionSchema", () => {
	test("approving or changing the role needs a valid role", () => {
		assert.deepEqual(
			mcpAccessDecisionSchema.parse({ action: "approve", role: "editor" }),
			{ action: "approve", role: "editor", areas: ["main"] },
		);
		assert.deepEqual(
			mcpAccessDecisionSchema.parse({ action: "set_role", role: "reader" }),
			{ action: "set_role", role: "reader" },
		);
		for (const body of [
			{ action: "approve" },
			{ action: "approve", role: "admin" },
			{ action: "set_role", role: null },
		]) {
			assert.equal(mcpAccessDecisionSchema.safeParse(body).success, false);
		}
	});

	test("areas are Main unless picked, at least one, deduplicated and ordered", () => {
		assert.deepEqual(
			mcpAccessDecisionSchema.parse({
				action: "approve",
				role: "reader",
				areas: ["dev", "main", "dev"],
			}),
			{ action: "approve", role: "reader", areas: ["main", "dev"] },
		);
		assert.deepEqual(
			mcpAccessDecisionSchema.parse({ action: "set_areas", areas: ["dev"] }),
			{ action: "set_areas", areas: ["dev"] },
		);
		for (const body of [
			{ action: "approve", role: "editor", areas: [] },
			{ action: "approve", role: "editor", areas: ["finance"] },
			{ action: "set_areas", areas: [] },
			{ action: "set_areas", areas: ["main", "other"] },
			{ action: "set_areas", areas: "main" },
			{ action: "set_areas" },
		]) {
			assert.equal(
				mcpAccessDecisionSchema.safeParse(body).success,
				false,
				JSON.stringify(body),
			);
		}
	});

	test("normalizeMcpAccessAreas keeps the canonical order", () => {
		assert.deepEqual(normalizeMcpAccessAreas(["dev", "main", "dev"]), [
			"main",
			"dev",
		]);
		assert.deepEqual(normalizeMcpAccessAreas(["alumni", "main"]), [
			"main",
			"alumni",
		]);
		assert.deepEqual(normalizeMcpAccessAreas([]), []);
		assert.deepEqual(MCP_ACCESS_AREAS, ["main", "dev", "alumni"]);
	});

	test("deny and revoke take an optional, trimmed note", () => {
		assert.deepEqual(mcpAccessDecisionSchema.parse({ action: "deny" }), {
			action: "deny",
			note: null,
		});
		assert.deepEqual(
			mcpAccessDecisionSchema.parse({ action: "revoke", note: "  left  " }),
			{ action: "revoke", note: "left" },
		);
		assert.deepEqual(
			mcpAccessDecisionSchema.parse({ action: "deny", note: "   " }),
			{ action: "deny", note: null },
		);
		assert.equal(
			mcpAccessDecisionSchema.safeParse({
				action: "deny",
				note: "x".repeat(MCP_ACCESS_NOTE_MAX_LENGTH + 1),
			}).success,
			false,
		);
	});

	test("rejects unknown actions", () => {
		assert.equal(
			mcpAccessDecisionSchema.safeParse({ action: "delete" }).success,
			false,
		);
		assert.equal(mcpAccessDecisionSchema.safeParse({}).success, false);
	});

	test("each action applies to the statuses it can change", () => {
		assert.deepEqual(MCP_ACCESS_ACTION_FROM, {
			approve: ["pending", "denied"],
			set_role: ["approved"],
			set_areas: ["approved"],
			deny: ["pending"],
			revoke: ["approved"],
		});
	});
});
