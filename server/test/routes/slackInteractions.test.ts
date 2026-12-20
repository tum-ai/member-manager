import "../setup.js";
import assert from "node:assert";
import { createHmac } from "node:crypto";
import { after, afterEach, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import {
	resetSlackNotifier,
	setReimbursementStatusSlackNotifier,
} from "../../src/lib/slackNotifier.js";
import { closeTestApp, getTestApp, resetDatabase } from "../helpers.js";
import {
	MOCK_ADMIN_ID,
	MOCK_REIMBURSEMENT_NEWER_ID,
	MOCK_REIMBURSEMENT_OLDER_ID,
	mockDatabase,
} from "../mocks/supabase.js";

const PDF_BASE64 = "JVBERi0xLjQ=";

async function waitForAssertion(assertion: () => void): Promise<void> {
	let lastError: unknown;
	for (let attempt = 0; attempt < 50; attempt += 1) {
		try {
			assertion();
			return;
		} catch (error) {
			lastError = error;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	}
	throw lastError;
}

function signedSlackPayload(payload: Record<string, unknown>, secret: string) {
	const body = new URLSearchParams({
		payload: JSON.stringify(payload),
	}).toString();
	const timestamp = String(Math.floor(Date.now() / 1000));
	const signature = `v0=${createHmac("sha256", secret)
		.update(`v0:${timestamp}:${body}`)
		.digest("hex")}`;

	return {
		body,
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			"x-slack-request-timestamp": timestamp,
			"x-slack-signature": signature,
		},
	};
}

describe("Slack interaction routes", async () => {
	let app: FastifyInstance;
	const originalFetch = globalThis.fetch;
	const originalEnv = {
		signingSecret: process.env.SLACK_SIGNING_SECRET,
		slackBotToken: process.env.SLACK_BOT_TOKEN,
		bbClient: process.env.BUCHHALTUNGSBUTLER_API_CLIENT,
		bbSecret: process.env.BUCHHALTUNGSBUTLER_API_SECRET,
		bbKey: process.env.BUCHHALTUNGSBUTLER_API_KEY,
		bbBaseUrl: process.env.BUCHHALTUNGSBUTLER_API_BASE_URL,
		bbSyncEnabled: process.env.BUCHHALTUNGSBUTLER_SYNC_ENABLED,
	};

	before(async () => {
		app = await getTestApp();
	});

	after(async () => {
		resetSlackNotifier();
		await closeTestApp();
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		resetSlackNotifier();
		for (const [key, value] of Object.entries({
			SLACK_SIGNING_SECRET: originalEnv.signingSecret,
			SLACK_BOT_TOKEN: originalEnv.slackBotToken,
			BUCHHALTUNGSBUTLER_API_CLIENT: originalEnv.bbClient,
			BUCHHALTUNGSBUTLER_API_SECRET: originalEnv.bbSecret,
			BUCHHALTUNGSBUTLER_API_KEY: originalEnv.bbKey,
			BUCHHALTUNGSBUTLER_API_BASE_URL: originalEnv.bbBaseUrl,
			BUCHHALTUNGSBUTLER_SYNC_ENABLED: originalEnv.bbSyncEnabled,
		})) {
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
	});

	test("rejects unsigned Slack interactions", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";

		const response = await app.inject({
			method: "POST",
			url: "/api/slack/interactions",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				"x-slack-request-timestamp": String(Math.floor(Date.now() / 1000)),
				"x-slack-signature": "v0=bad",
			},
			payload: new URLSearchParams({ payload: "{}" }).toString(),
		});

		assert.strictEqual(response.statusCode, 401);
	});

	test("acknowledges the requester status link button without replying", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";

		const fetchCalls: string[] = [];
		globalThis.fetch = (async (input) => {
			fetchCalls.push(String(input));
			return new Response("ok", { status: 200 });
		}) as typeof fetch;

		const signed = signedSlackPayload(
			{
				type: "block_actions",
				user: { id: "UREQUESTER" },
				response_url: "https://hooks.slack.com/response",
				actions: [{ action_id: "open_reimbursement_tool" }],
			},
			"test-secret",
		);

		const response = await app.inject({
			method: "POST",
			url: "/api/slack/interactions",
			headers: signed.headers,
			payload: signed.body,
		});

		assert.strictEqual(response.statusCode, 200);
		assert.strictEqual(response.body, "");
		assert.deepStrictEqual(fetchCalls, []);
	});

	test("acknowledges the reviewer's finance review link button without replying", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";

		const fetchCalls: string[] = [];
		globalThis.fetch = (async (input) => {
			fetchCalls.push(String(input));
			return new Response("ok", { status: 200 });
		}) as typeof fetch;

		const signed = signedSlackPayload(
			{
				type: "block_actions",
				user: { id: "UREVIEWER" },
				response_url: "https://hooks.slack.com/response",
				actions: [{ action_id: "open_reimbursement_review" }],
			},
			"test-secret",
		);

		const response = await app.inject({
			method: "POST",
			url: "/api/slack/interactions",
			headers: signed.headers,
			payload: signed.body,
		});

		assert.strictEqual(response.statusCode, 200);
		assert.strictEqual(response.body, "");
		assert.deepStrictEqual(fetchCalls, []);
	});

	test("still answers unknown Slack actions with an ephemeral acknowledgement", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";

		const signed = signedSlackPayload(
			{
				type: "block_actions",
				user: { id: "UREQUESTER" },
				actions: [{ action_id: "some_unknown_action" }],
			},
			"test-secret",
		);

		const response = await app.inject({
			method: "POST",
			url: "/api/slack/interactions",
			headers: signed.headers,
			payload: signed.body,
		});

		assert.strictEqual(response.statusCode, 200);
		assert.deepStrictEqual(response.json(), {
			response_type: "ephemeral",
			replace_original: false,
			text: "Action acknowledged.",
		});
	});

	test("lets finance reviewers approve from Slack", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";
		process.env.SLACK_BOT_TOKEN = "xoxb-test";
		setReimbursementStatusSlackNotifier(async () => {});

		const delayedMessages: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = String(input);
			if (url === "https://hooks.slack.com/response") {
				delayedMessages.push(
					String(JSON.parse(String(init?.body ?? "{}") || "{}").text ?? ""),
				);
				return new Response("ok", { status: 200 });
			}

			assert.strictEqual(url, "https://slack.com/api/users.info");
			return new Response(
				JSON.stringify({
					ok: true,
					user: { profile: { email: "admin@test.com" } },
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;

		const clickApprove = async () => {
			const signed = signedSlackPayload(
				{
					type: "block_actions",
					user: { id: "UADMIN" },
					response_url: "https://hooks.slack.com/response",
					actions: [
						{
							action_id: "reimbursement_approve",
							value: MOCK_REIMBURSEMENT_OLDER_ID,
						},
					],
				},
				"test-secret",
			);
			const response = await app.inject({
				method: "POST",
				url: "/api/slack/interactions",
				headers: signed.headers,
				payload: signed.body,
			});
			assert.strictEqual(response.statusCode, 200);
			assert.match(JSON.parse(response.payload).text, /Processing/);
		};
		const findOlder = () =>
			mockDatabase.reimbursements.find(
				(row) => row.id === MOCK_REIMBURSEMENT_OLDER_ID,
			);

		// The first click is only the first approval.
		await clickApprove();
		await waitForAssertion(() => {
			assert.ok(findOlder()?.first_approved_at);
			assert.strictEqual(findOlder()?.approval_status, "pending");
			assert.match(delayedMessages.at(-1) ?? "", /first approval/);
		});

		// The second click is the final approval.
		await clickApprove();
		await waitForAssertion(() => {
			assert.strictEqual(findOlder()?.approval_status, "approved");
			assert.match(delayedMessages.at(-1) ?? "", /approved\.$/);
		});
	});

	test("a stale Slack approve button can't approve a rejected request", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";
		process.env.SLACK_BOT_TOKEN = "xoxb-test";
		const notifications: unknown[] = [];
		setReimbursementStatusSlackNotifier(async (payload) => {
			notifications.push(payload);
		});

		const row = mockDatabase.reimbursements.find(
			(candidate) => candidate.id === MOCK_REIMBURSEMENT_OLDER_ID,
		);
		assert.ok(row);
		Object.assign(row, {
			approval_status: "not_approved",
			status: "rejected",
			rejection_reason: "Receipt missing",
		});

		const delayedMessages: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = String(input);
			if (url === "https://hooks.slack.com/response") {
				delayedMessages.push(
					String(JSON.parse(String(init?.body ?? "{}") || "{}").text ?? ""),
				);
				return new Response("ok", { status: 200 });
			}
			assert.strictEqual(url, "https://slack.com/api/users.info");
			return new Response(
				JSON.stringify({
					ok: true,
					user: { profile: { email: "admin@test.com" } },
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;

		const signed = signedSlackPayload(
			{
				type: "block_actions",
				user: { id: "UADMIN" },
				response_url: "https://hooks.slack.com/response",
				actions: [
					{
						action_id: "reimbursement_approve",
						value: MOCK_REIMBURSEMENT_OLDER_ID,
					},
				],
			},
			"test-secret",
		);
		const response = await app.inject({
			method: "POST",
			url: "/api/slack/interactions",
			headers: signed.headers,
			payload: signed.body,
		});

		assert.strictEqual(response.statusCode, 200);
		await waitForAssertion(() => {
			assert.match(
				delayedMessages.at(-1) ?? "",
				/Rejected requests can't be approved/,
			);
		});
		assert.strictEqual(row.approval_status, "not_approved");
		assert.strictEqual(row.status, "rejected");
		assert.strictEqual(row.rejection_reason, "Receipt missing");
		assert.strictEqual(row.first_approved_at ?? null, null);
		assert.deepStrictEqual(notifications, []);
	});

	test("an approve button from before a resubmission can't approve the new version", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";
		process.env.SLACK_BOT_TOKEN = "xoxb-test";
		setReimbursementStatusSlackNotifier(async () => {});

		// Rejected, then resubmitted with changed details: pending again,
		// same id, round 1.
		const row = mockDatabase.reimbursements.find(
			(candidate) => candidate.id === MOCK_REIMBURSEMENT_OLDER_ID,
		);
		assert.ok(row);
		Object.assign(row, { amount: 1000, resubmission_count: 1 });

		const delayedMessages: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = String(input);
			if (url === "https://hooks.slack.com/response") {
				delayedMessages.push(
					String(JSON.parse(String(init?.body ?? "{}") || "{}").text ?? ""),
				);
				return new Response("ok", { status: 200 });
			}
			return new Response(
				JSON.stringify({
					ok: true,
					user: { profile: { email: "admin@test.com" } },
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;

		const click = async (value: string) => {
			const signed = signedSlackPayload(
				{
					type: "block_actions",
					user: { id: "UADMIN" },
					response_url: "https://hooks.slack.com/response",
					actions: [{ action_id: "reimbursement_approve", value }],
				},
				"test-secret",
			);
			const response = await app.inject({
				method: "POST",
				url: "/api/slack/interactions",
				headers: signed.headers,
				payload: signed.body,
			});
			assert.strictEqual(response.statusCode, 200);
		};
		const findOlder = () =>
			mockDatabase.reimbursements.find(
				(candidate) => candidate.id === MOCK_REIMBURSEMENT_OLDER_ID,
			);

		// The original DM's button carries only the id, i.e. round 0.
		await click(MOCK_REIMBURSEMENT_OLDER_ID);
		await waitForAssertion(() => {
			assert.match(delayedMessages.at(-1) ?? "", /earlier version/);
		});
		assert.strictEqual(findOlder()?.first_approved_at ?? null, null);

		// The resubmission DM's button names round 1 and works.
		await click(`${MOCK_REIMBURSEMENT_OLDER_ID}#1`);
		await waitForAssertion(() => {
			assert.ok(findOlder()?.first_approved_at);
			assert.match(delayedMessages.at(-1) ?? "", /first approval/);
		});
	});

	test("doesn't sync to BuchhaltungsButler on a first approval", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";
		process.env.SLACK_BOT_TOKEN = "xoxb-test";
		setReimbursementStatusSlackNotifier(async () => {});

		const bbRequests: string[] = [];
		const delayedMessages: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = String(input);
			if (url === "https://hooks.slack.com/response") {
				delayedMessages.push(
					String(JSON.parse(String(init?.body ?? "{}") || "{}").text ?? ""),
				);
				return new Response("ok", { status: 200 });
			}
			if (url === "https://slack.com/api/users.info") {
				return new Response(
					JSON.stringify({
						ok: true,
						user: { profile: { email: "admin@test.com" } },
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			bbRequests.push(url);
			return new Response("{}", { status: 200 });
		}) as typeof fetch;

		const signed = signedSlackPayload(
			{
				type: "block_actions",
				user: { id: "UADMIN" },
				response_url: "https://hooks.slack.com/response",
				actions: [
					{
						action_id: "reimbursement_approve_sync_bb",
						value: MOCK_REIMBURSEMENT_OLDER_ID,
					},
				],
			},
			"test-secret",
		);
		const response = await app.inject({
			method: "POST",
			url: "/api/slack/interactions",
			headers: signed.headers,
			payload: signed.body,
		});

		assert.strictEqual(response.statusCode, 200);
		await waitForAssertion(() => {
			assert.match(delayedMessages.at(-1) ?? "", /first approval/);
		});
		assert.strictEqual(
			mockDatabase.reimbursements.find(
				(row) => row.id === MOCK_REIMBURSEMENT_OLDER_ID,
			)?.approval_status,
			"pending",
		);
		assert.deepStrictEqual(bbRequests, []);
	});

	test("lets finance reviewers approve and sync to BuchhaltungsButler from Slack", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";
		process.env.SLACK_BOT_TOKEN = "xoxb-test";
		process.env.BUCHHALTUNGSBUTLER_API_CLIENT = "client-id";
		process.env.BUCHHALTUNGSBUTLER_API_SECRET = "client-secret";
		process.env.BUCHHALTUNGSBUTLER_API_KEY = "customer-key";
		process.env.BUCHHALTUNGSBUTLER_API_BASE_URL = "https://bb.test/api/v1";
		process.env.BUCHHALTUNGSBUTLER_SYNC_ENABLED = "true";
		setReimbursementStatusSlackNotifier(async () => {});

		const bbRequests: string[] = [];
		const delayedMessages: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = String(input);
			if (url === "https://hooks.slack.com/response") {
				delayedMessages.push(
					String(JSON.parse(String(init?.body ?? "{}") || "{}").text ?? ""),
				);
				return new Response("ok", { status: 200 });
			}

			if (url === "https://slack.com/api/users.info") {
				return new Response(
					JSON.stringify({
						ok: true,
						user: { profile: { email: "admin@test.com" } },
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}

			bbRequests.push(url);
			const body = new URLSearchParams(String(init?.body ?? ""));
			assert.strictEqual(body.get("api_key"), "customer-key");
			if (url.endsWith("/receipts/upload")) {
				assert.strictEqual(body.get("file"), PDF_BASE64);
				return new Response(
					JSON.stringify({
						success: true,
						message: "",
						id_by_customer: "654",
						filename: "receipt654",
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}

			assert.ok(url.endsWith("/comments/add"));
			return new Response(JSON.stringify({ success: true, message: "" }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}) as typeof fetch;

		const signed = signedSlackPayload(
			{
				type: "block_actions",
				user: { id: "UADMIN" },
				response_url: "https://hooks.slack.com/response",
				actions: [
					{
						action_id: "reimbursement_approve_sync_bb",
						value: MOCK_REIMBURSEMENT_NEWER_ID,
					},
				],
			},
			"test-secret",
		);

		const response = await app.inject({
			method: "POST",
			url: "/api/slack/interactions",
			headers: signed.headers,
			payload: signed.body,
		});

		assert.strictEqual(response.statusCode, 200);
		assert.match(JSON.parse(response.payload).text, /Processing/);
		await waitForAssertion(() => {
			assert.deepStrictEqual(bbRequests, [
				"https://bb.test/api/v1/receipts/upload",
				"https://bb.test/api/v1/comments/add",
			]);
			const request = mockDatabase.reimbursements.find(
				(row) => row.id === MOCK_REIMBURSEMENT_NEWER_ID,
			);
			assert.strictEqual(request?.bb_sync_status, "synced");
			assert.strictEqual(request?.bb_receipt_id_by_customer, "654");
			assert.match(delayedMessages.at(-1) ?? "", /synced/);
		});
	});

	test("saves a TUM.ai Day Yes RSVP before responding to Slack", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";
		process.env.SLACK_BOT_TOKEN = "xoxb-test";

		const delayedMessages: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = String(input);
			if (url === "https://hooks.slack.com/response") {
				delayedMessages.push(
					String(JSON.parse(String(init?.body ?? "{}") || "{}").text ?? ""),
				);
				return new Response("ok", { status: 200 });
			}

			assert.strictEqual(url, "https://slack.com/api/users.info");
			return new Response(
				JSON.stringify({
					ok: true,
					user: { profile: { email: "admin@test.com" } },
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;

		const signed = signedSlackPayload(
			{
				type: "block_actions",
				user: { id: "UADMIN" },
				response_url: "https://hooks.slack.com/response",
				actions: [
					{
						action_id: "tumai_day_rsvp_yes",
						value: "tumai-day-1",
					},
				],
			},
			"test-secret",
		);

		const response = await app.inject({
			method: "POST",
			url: "/api/slack/interactions",
			headers: signed.headers,
			payload: signed.body,
		});

		assert.strictEqual(response.statusCode, 200);
		// The upsert happens inline, so the row must exist as soon as Slack gets the response.
		const row = mockDatabase.tumai_day_responses.find(
			(r) => r.tumai_day_id === "tumai-day-1",
		);
		assert.strictEqual(row?.user_id, MOCK_ADMIN_ID);
		assert.strictEqual(row?.status, "yes");
		assert.match(delayedMessages.at(-1) ?? "", /Yes/);
	});

	test("saves a TUM.ai Day No RSVP with reason from the modal submission", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";
		process.env.SLACK_BOT_TOKEN = "xoxb-test";

		const delayedMessages: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = String(input);
			if (url === "https://hooks.slack.com/response") {
				delayedMessages.push(
					String(JSON.parse(String(init?.body ?? "{}") || "{}").text ?? ""),
				);
				return new Response("ok", { status: 200 });
			}

			assert.strictEqual(url, "https://slack.com/api/users.info");
			return new Response(
				JSON.stringify({
					ok: true,
					user: { profile: { email: "admin@test.com" } },
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;

		const signed = signedSlackPayload(
			{
				type: "view_submission",
				user: { id: "UADMIN" },
				view: {
					callback_id: "tumai_day_rsvp_reason_modal",
					private_metadata: JSON.stringify({
						tumai_day_id: "tumai-day-1",
						response_url: "https://hooks.slack.com/response",
					}),
					state: {
						values: {
							reason_block: { reason_input: { value: "exams" } },
						},
					},
				},
			},
			"test-secret",
		);

		const response = await app.inject({
			method: "POST",
			url: "/api/slack/interactions",
			headers: signed.headers,
			payload: signed.body,
		});

		assert.strictEqual(response.statusCode, 200);
		const row = mockDatabase.tumai_day_responses.find(
			(r) => r.tumai_day_id === "tumai-day-1",
		);
		assert.strictEqual(row?.user_id, MOCK_ADMIN_ID);
		assert.strictEqual(row?.status, "no");
		assert.strictEqual(row?.reason, "exams");
		assert.match(delayedMessages.at(-1) ?? "", /No/);
	});

	function modalSubmission(privateMetadata: string, reason = "exams") {
		return signedSlackPayload(
			{
				type: "view_submission",
				user: { id: "UADMIN" },
				view: {
					callback_id: "tumai_day_rsvp_reason_modal",
					private_metadata: privateMetadata,
					state: {
						values: { reason_block: { reason_input: { value: reason } } },
					},
				},
			},
			"test-secret",
		);
	}

	async function postModal(signed: ReturnType<typeof signedSlackPayload>) {
		return app.inject({
			method: "POST",
			url: "/api/slack/interactions",
			headers: signed.headers,
			payload: signed.body,
		});
	}

	test("answers 400 for malformed modal metadata", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";
		const response = await postModal(modalSubmission("{not json"));
		assert.strictEqual(response.statusCode, 400);
	});

	test("escapes the RSVP reason in the confirmation message", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";
		process.env.SLACK_BOT_TOKEN = "xoxb-test";
		const delayedMessages: string[] = [];
		globalThis.fetch = (async (input, init) => {
			if (String(input) === "https://hooks.slack.com/response") {
				delayedMessages.push(
					String(JSON.parse(String(init?.body ?? "{}")).text ?? ""),
				);
				return new Response("ok");
			}
			return new Response(
				JSON.stringify({
					ok: true,
					user: { profile: { email: "admin@test.com" } },
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;

		const response = await postModal(
			modalSubmission(
				JSON.stringify({
					tumai_day_id: "tumai-day-1",
					response_url: "https://hooks.slack.com/response",
				}),
				"<!channel> <https://evil.example|click>",
			),
		);

		assert.strictEqual(response.statusCode, 200);
		const message = delayedMessages.at(-1) ?? "";
		assert.ok(!message.includes("<!channel>"));
		assert.ok(!message.includes("<https://evil.example"));
		assert.match(message, /&lt;/);
	});

	test("never posts to a response_url outside hooks.slack.com", async () => {
		resetDatabase();
		process.env.SLACK_SIGNING_SECRET = "test-secret";
		process.env.SLACK_BOT_TOKEN = "xoxb-test";
		const posted: string[] = [];
		globalThis.fetch = (async (input) => {
			const url = String(input);
			if (!url.startsWith("https://slack.com/api/")) posted.push(url);
			return new Response(
				JSON.stringify({
					ok: true,
					user: { profile: { email: "admin@test.com" } },
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;

		const response = await postModal(
			modalSubmission(
				JSON.stringify({
					tumai_day_id: "tumai-day-1",
					response_url: "https://attacker.example/steal",
				}),
			),
		);

		assert.strictEqual(response.statusCode, 200);
		assert.deepStrictEqual(posted, []);
	});
});
