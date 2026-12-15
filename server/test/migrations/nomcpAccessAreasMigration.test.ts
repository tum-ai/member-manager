import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { MCP_ACCESS_AREAS } from "@member-manager/shared";
import "../setup.js";
import { asRequest, runInRollback } from "./localDatabase.js";

const MIGRATIONS_DIR = new URL(
	"../../../supabase/migrations/",
	import.meta.url,
);
const migration = readFileSync(
	new URL("20261214120000_nomcp_access_areas.sql", MIGRATIONS_DIR),
	"utf8",
);
const previous = readFileSync(
	new URL("20261102180000_nomcp_access_approval.sql", MIGRATIONS_DIR),
	"utf8",
);
const RUN_LOCAL_RLS_TESTS = process.env.RUN_LOCAL_SUPABASE_RLS_TESTS === "true";

const BACKFILL_STATEMENT =
	migration.match(
		/update "public"\."mcp_access" set "areas" = '\{main,dev\}' where "status" = 'approved';/,
	)?.[0] ?? "";

/** The function definition up to its closing `$$;`. */
const functionBody = (sql: string): string =>
	sql.match(
		/create or replace function "public"\."mcp_principal"\(\)[\s\S]*?\n\$\$;/,
	)?.[0] ?? "";

test("areas default to Main and only hold known areas, at least one", () => {
	assert.match(
		migration,
		/add column if not exists "areas" text\[\] not null default '\{main\}'\s+constraint "mcp_access_areas_known"[\s\S]*?check \("areas" in \('\{main\}'::text\[\], '\{dev\}'::text\[\], '\{main,dev\}'::text\[\]\)\);/,
	);
	// The areas known then; 20261215120000_nomcp_alumni_area.sql adds `alumni`.
	assert.deepStrictEqual(
		MCP_ACCESS_AREAS.filter((area) => area !== "alumni"),
		["main", "dev"],
	);
});

test("members approved before areas existed keep Dev", () => {
	assert.ok(BACKFILL_STATEMENT);
});

test("members may read their own areas", () => {
	assert.match(
		migration,
		/grant select \("areas"\) on table "public"\."mcp_access" to authenticated;/,
	);
});

test("mcp_principal v3 only adds access_areas to v2", () => {
	const v2 = functionBody(previous);
	const v3 = functionBody(migration);
	assert.ok(v2 && v3);
	const added =
		",\n        'access_areas', case when v_access.status = 'approved' then to_jsonb(v_access.areas) end";
	const anchor =
		"'access_role', case when v_access.status = 'approved' then v_access.role end";
	assert.ok(v3.includes(anchor + added));
	assert.strictEqual(v3.replace(added, ""), v2);
	assert.match(
		migration,
		/revoke all on function "public"\."mcp_principal"\(\) from public, anon;\s+grant execute on function "public"\."mcp_principal"\(\) to authenticated;/,
	);
	assert.match(migration, /contract v3/);
});

// Seeded accounts (supabase/seed.sql).
const ADMIN_ID = "00000000-0000-0000-0000-000000000001";
const MEMBER_ID = "00000000-0000-0000-0000-000000000006"; // active, user role
const CLIENT_ID = "00000000-0000-4000-8000-0000000c11e3";

const appClaims = (sub: string) => ({
	sub,
	role: "authenticated",
	client_id: CLIENT_ID,
});

const clearAccess = (userId: string) =>
	`delete from public.mcp_access where user_id = '${userId}'`;

const PRINCIPAL_AREAS =
	"select p ->> 'access_status', coalesce(p -> 'access_areas', 'null'::jsonb) from public.mcp_principal() p";

describe("nomcp access areas against the local database", {
	skip: !RUN_LOCAL_RLS_TESTS,
}, () => {
	test("a new row gets Main only", () => {
		const output = runInRollback([
			clearAccess(MEMBER_ID),
			`insert into public.mcp_access (user_id) values ('${MEMBER_ID}')`,
			`select areas from public.mcp_access where user_id = '${MEMBER_ID}'`,
		]);
		assert.deepStrictEqual(output, ["{main}"]);
	});

	test("the backfill gives approved members Dev and leaves the others on Main", () => {
		const output = runInRollback([
			"delete from public.mcp_access",
			`insert into public.mcp_access (user_id, status, role, areas) values
				('${ADMIN_ID}', 'approved', 'editor', '{main}'),
				('${MEMBER_ID}', 'pending', null, '{main}')`,
			BACKFILL_STATEMENT,
			`select status || ' ' || areas::text from public.mcp_access order by status`,
		]);
		assert.deepStrictEqual(output, ["approved {main,dev}", "pending {main}"]);
	});

	test("the seeded admins have Main and Dev", () => {
		const [output] = runInRollback([
			`select areas from public.mcp_access where user_id = '${ADMIN_ID}'`,
		]);
		assert.strictEqual(output, "{main,dev}");
	});

	test("empty, unknown, duplicate, reordered, nested and missing areas are refused", () => {
		for (const areas of [
			"'{}'",
			"'{main,finance}'",
			"'{other}'",
			"'{main,main}'",
			"'{dev,main}'",
			"'{{main,dev}}'",
			"'[0:1]={main,dev}'",
			"'{main,NULL}'",
			"null",
		]) {
			assert.throws(
				() =>
					runInRollback([
						clearAccess(MEMBER_ID),
						`insert into public.mcp_access (user_id, areas) values ('${MEMBER_ID}', ${areas})`,
					]),
				areas === "null"
					? /null value in column "areas"/
					: /mcp_access_areas_known/,
				areas,
			);
		}
	});

	test("mcp_principal returns the areas only while approved", () => {
		const withAccess = (status: string, role: string | null, areas: string) =>
			runInRollback([
				clearAccess(MEMBER_ID),
				`insert into public.mcp_access (user_id, status, role, areas, decided_at)
				values ('${MEMBER_ID}', '${status}', ${role ? `'${role}'` : "null"}, '${areas}', now())`,
				...asRequest(appClaims(MEMBER_ID)),
				PRINCIPAL_AREAS,
			]);
		assert.deepStrictEqual(withAccess("approved", "reader", "{main}"), [
			'approved|["main"]',
		]);
		assert.deepStrictEqual(withAccess("approved", "editor", "{main,dev}"), [
			'approved|["main", "dev"]',
		]);
		assert.deepStrictEqual(withAccess("approved", "editor", "{dev}"), [
			'approved|["dev"]',
		]);
		assert.deepStrictEqual(withAccess("denied", null, "{main,dev}"), [
			"denied|null",
		]);
		assert.deepStrictEqual(withAccess("pending", null, "{main}"), [
			"pending|null",
		]);
	});

	test("members read their own areas, app tokens nothing", () => {
		const read = (claims: Record<string, unknown>) =>
			runInRollback([
				clearAccess(MEMBER_ID),
				`insert into public.mcp_access (user_id, status, role, areas)
				values ('${MEMBER_ID}', 'approved', 'reader', '{dev}')`,
				...asRequest(claims),
				"select areas from public.mcp_access",
			]);
		assert.deepStrictEqual(read({ sub: MEMBER_ID, role: "authenticated" }), [
			"{dev}",
		]);
		assert.deepStrictEqual(read(appClaims(MEMBER_ID)), []);
	});
});
