import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { MCP_ACCESS_AREAS } from "@member-manager/shared";
import "../setup.js";
import { asRequest, runInRollback } from "./localDatabase.js";

const migration = readFileSync(
	new URL(
		"../../../supabase/migrations/20261215120000_nomcp_alumni_area.sql",
		import.meta.url,
	),
	"utf8",
);
const RUN_LOCAL_RLS_TESTS = process.env.RUN_LOCAL_SUPABASE_RLS_TESTS === "true";

/** Every non-empty subset of the areas, in canonical order. */
const canonicalSets = (areas: readonly string[]): string[] =>
	Array.from({ length: 2 ** areas.length - 1 }, (_, index) =>
		areas.filter((_area, bit) => (index + 1) & (1 << bit)),
	).map((set) => `{${set.join(",")}}`);

test("the check allows exactly the canonical sets of the shared areas", () => {
	const allowed = [...migration.matchAll(/'(\{[a-z,]+\})'::text\[\]/g)].map(
		([, set]) => set,
	);
	assert.deepStrictEqual(
		[...allowed].sort(),
		canonicalSets(MCP_ACCESS_AREAS).sort(),
	);
	assert.match(
		migration,
		/drop constraint "mcp_access_areas_known";\s+alter table "public"\."mcp_access"\s+add constraint "mcp_access_areas_known"/,
	);
});

test("nobody gets Alumni automatically and mcp_principal stays v3", () => {
	assert.doesNotMatch(migration, /^\s*update\b/im);
	assert.doesNotMatch(migration, /create or replace function/i);
});

// Seeded account (supabase/seed.sql): active, user role.
const MEMBER_ID = "00000000-0000-0000-0000-000000000006";
const CLIENT_ID = "00000000-0000-4000-8000-0000000c11e3";

const clearAccess = `delete from public.mcp_access where user_id = '${MEMBER_ID}'`;

describe("the alumni area against the local database", {
	skip: !RUN_LOCAL_RLS_TESTS,
}, () => {
	test("every canonical set is stored and returned while approved", () => {
		for (const areas of canonicalSets(MCP_ACCESS_AREAS)) {
			const output = runInRollback([
				clearAccess,
				`insert into public.mcp_access (user_id, status, role, areas, decided_at)
				values ('${MEMBER_ID}', 'approved', 'reader', '${areas}', now())`,
				...asRequest({
					sub: MEMBER_ID,
					role: "authenticated",
					client_id: CLIENT_ID,
				}),
				"select p -> 'access_areas' from public.mcp_principal() p",
			]);
			const expected = areas
				.slice(1, -1)
				.split(",")
				.map((area) => `"${area}"`)
				.join(", ");
			assert.deepStrictEqual(output, [`[${expected}]`], areas);
		}
	});

	test("unknown, duplicate and reordered sets with alumni are refused", () => {
		for (const areas of [
			"'{alumni,main}'",
			"'{alumni,dev}'",
			"'{main,alumni,dev}'",
			"'{alumni,alumni}'",
			"'{main,alumni,finance}'",
		]) {
			assert.throws(
				() =>
					runInRollback([
						clearAccess,
						`insert into public.mcp_access (user_id, areas) values ('${MEMBER_ID}', ${areas})`,
					]),
				/mcp_access_areas_known/,
				areas,
			);
		}
	});
});
