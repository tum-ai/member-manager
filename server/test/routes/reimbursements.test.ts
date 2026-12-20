import "../setup.js";
import assert from "node:assert";
import { after, afterEach, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import JSZip from "jszip";
import { clearEcbExchangeRateCache } from "../../src/lib/ecbExchangeRates.js";
import {
	resetSlackNotifier,
	setReimbursementSlackNotifier,
	setReimbursementStatusSlackNotifier,
} from "../../src/lib/slackNotifier.js";
import { approveReimbursementRequest } from "../../src/routes/reimbursements.js";
import {
	authHeaders,
	closeTestApp,
	getTestApp,
	resetDatabase,
	testTokens,
	testUserIds,
} from "../helpers.js";
import {
	MOCK_OTHER_USER_REIMBURSEMENT_ID,
	MOCK_REIMBURSEMENT_NEWER_ID,
	MOCK_REIMBURSEMENT_OLDER_ID,
	mockDatabase,
	mockStorage,
	mockSupabaseErrors,
} from "../mocks/supabase.js";

const PDF_BASE64 = "JVBERi0xLjQ=";
const ONE_BY_ONE_JPEG_BASE64 =
	"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAH/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAEFAqf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/ASP/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/ASP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAY/Aqf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/IV//2gAMAwEAAgADAAAAEP/EFBQRAQAAAAAAAAAAAAAAAAAAACD/2gAIAQMBAT8QIP/EFBQRAQAAAAAAAAAAAAAAAAAAACD/2gAIAQIBAT8QIP/EFBQRAQAAAAAAAAAAAAAAAAAAACD/2gAIAQEAAT8QIP/Z";

describe("Reimbursement Routes", async () => {
	let app: FastifyInstance;
	const originalFetch = globalThis.fetch;
	const originalOpenAiApiKey = process.env.OPENAI_API_KEY;
	const originalBuchhaltungsButlerEnv = {
		apiClient: process.env.BUCHHALTUNGSBUTLER_API_CLIENT,
		apiSecret: process.env.BUCHHALTUNGSBUTLER_API_SECRET,
		apiKey: process.env.BUCHHALTUNGSBUTLER_API_KEY,
		apiBaseUrl: process.env.BUCHHALTUNGSBUTLER_API_BASE_URL,
		syncEnabled: process.env.BUCHHALTUNGSBUTLER_SYNC_ENABLED,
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
		if (originalOpenAiApiKey === undefined) {
			delete process.env.OPENAI_API_KEY;
		} else {
			process.env.OPENAI_API_KEY = originalOpenAiApiKey;
		}
		for (const [key, value] of Object.entries({
			BUCHHALTUNGSBUTLER_API_CLIENT: originalBuchhaltungsButlerEnv.apiClient,
			BUCHHALTUNGSBUTLER_API_SECRET: originalBuchhaltungsButlerEnv.apiSecret,
			BUCHHALTUNGSBUTLER_API_KEY: originalBuchhaltungsButlerEnv.apiKey,
			BUCHHALTUNGSBUTLER_API_BASE_URL: originalBuchhaltungsButlerEnv.apiBaseUrl,
			BUCHHALTUNGSBUTLER_SYNC_ENABLED:
				originalBuchhaltungsButlerEnv.syncEnabled,
		})) {
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
	});

	describe("GET /api/reimbursements", () => {
		test("lists only the authenticated user's reimbursements", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "GET",
				url: "/api/reimbursements",
				headers: authHeaders(testTokens.user),
			});

			assert.strictEqual(response.statusCode, 200);
			const data = JSON.parse(response.payload);
			assert.deepStrictEqual(
				data.map((row: { id: string }) => row.id),
				[MOCK_REIMBURSEMENT_NEWER_ID, MOCK_REIMBURSEMENT_OLDER_ID],
			);
		});

		test("rejects unauthenticated requests", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "GET",
				url: "/api/reimbursements",
			});

			assert.strictEqual(response.statusCode, 401);
		});

		test("adds owner-scoped receipt URLs without the inline payload", async () => {
			resetDatabase();
			const withoutReceipt = mockDatabase.reimbursements.find(
				(row) => row.id === MOCK_REIMBURSEMENT_NEWER_ID,
			);
			assert.ok(withoutReceipt);
			withoutReceipt.receipt_base64 = null;

			const response = await app.inject({
				method: "GET",
				url: "/api/reimbursements",
				headers: authHeaders(testTokens.user),
			});

			assert.strictEqual(response.statusCode, 200);
			const data = JSON.parse(response.payload) as Array<
				Record<string, unknown>
			>;
			const older = data.find((row) => row.id === MOCK_REIMBURSEMENT_OLDER_ID);
			assert.ok(older);
			assert.strictEqual(older.receipt_has_payload, true);
			assert.strictEqual(
				older.receipt_view_url,
				`/api/reimbursements/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt`,
			);
			assert.strictEqual(
				older.receipt_download_url,
				`/api/reimbursements/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt?download=1`,
			);
			assert.strictEqual("receipt_base64" in older, false);
			assert.strictEqual(older.payment_iban, "DE89370400440532013000");

			const newer = data.find((row) => row.id === MOCK_REIMBURSEMENT_NEWER_ID);
			assert.ok(newer);
			assert.strictEqual(newer.receipt_has_payload, false);
			assert.strictEqual(newer.receipt_view_url, null);
			assert.strictEqual(newer.receipt_download_url, null);
		});
	});

	describe("GET /api/reimbursements/:requestId/receipt", () => {
		test("lets the requester view and download their own receipt", async () => {
			resetDatabase();

			const inline = await app.inject({
				method: "GET",
				url: `/api/reimbursements/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt`,
				headers: authHeaders(testTokens.user),
			});

			assert.strictEqual(inline.statusCode, 200);
			assert.strictEqual(inline.headers["content-type"], "application/pdf");
			assert.strictEqual(
				inline.headers["content-disposition"],
				'inline; filename="older.pdf"',
			);
			assert.strictEqual(inline.rawPayload.toString("utf8"), "%PDF-1.4");

			const download = await app.inject({
				method: "GET",
				url: `/api/reimbursements/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt?download=1`,
				headers: authHeaders(testTokens.user),
			});

			assert.strictEqual(download.statusCode, 200);
			assert.strictEqual(
				download.headers["content-disposition"],
				'attachment; filename="older.pdf"',
			);
		});

		test("redirects storage-backed own receipts to signed URLs", async () => {
			resetDatabase();
			const request = mockDatabase.reimbursements.find(
				(row) => row.id === MOCK_REIMBURSEMENT_OLDER_ID,
			);
			assert.ok(request);
			request.receipt_base64 = null;
			request.receipt_storage_bucket = "reimbursement-receipts";
			request.receipt_storage_path = `${testUserIds.user}/older.pdf`;
			mockStorage.set(
				`reimbursement-receipts/${request.receipt_storage_path}`,
				Buffer.from(PDF_BASE64, "base64"),
			);

			const response = await app.inject({
				method: "GET",
				url: `/api/reimbursements/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt?download=1`,
				headers: authHeaders(testTokens.user),
			});

			assert.strictEqual(response.statusCode, 302);
			assert.match(
				String(response.headers.location),
				/^https:\/\/mock-storage\.local\/reimbursement-receipts\//,
			);
			assert.match(String(response.headers.location), /download=older\.pdf/);
		});

		test("returns 404 for another member's receipt, same as a missing one", async () => {
			resetDatabase();

			const foreign = await app.inject({
				method: "GET",
				url: `/api/reimbursements/${MOCK_OTHER_USER_REIMBURSEMENT_ID}/receipt`,
				headers: authHeaders(testTokens.user),
			});
			const missing = await app.inject({
				method: "GET",
				url: "/api/reimbursements/00000000-0000-4000-8000-000000000000/receipt",
				headers: authHeaders(testTokens.user),
			});

			assert.strictEqual(foreign.statusCode, 404);
			assert.strictEqual(missing.statusCode, 404);
			assert.deepStrictEqual(
				JSON.parse(foreign.payload),
				JSON.parse(missing.payload),
			);
		});

		test("returns 404 for a non-uuid id without querying the database", async () => {
			resetDatabase();
			// A query would surface this as a 500; a 404 proves none ran.
			mockSupabaseErrors.tables.reimbursements = {
				message: 'invalid input syntax for type uuid: "not-a-uuid"',
			};

			const response = await app.inject({
				method: "GET",
				url: "/api/reimbursements/not-a-uuid/receipt",
				headers: authHeaders(testTokens.user),
			});

			assert.strictEqual(response.statusCode, 404);
			assert.deepStrictEqual(JSON.parse(response.payload), {
				error: "Receipt not found",
			});
		});

		test("does not grant reviewers access through the owner route", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "GET",
				url: `/api/reimbursements/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt`,
				headers: authHeaders(testTokens.admin),
			});

			assert.strictEqual(response.statusCode, 404);
		});

		test("returns 404 when the own request has no stored receipt", async () => {
			resetDatabase();
			const request = mockDatabase.reimbursements.find(
				(row) => row.id === MOCK_REIMBURSEMENT_OLDER_ID,
			);
			assert.ok(request);
			request.receipt_base64 = null;

			const response = await app.inject({
				method: "GET",
				url: `/api/reimbursements/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt`,
				headers: authHeaders(testTokens.user),
			});

			assert.strictEqual(response.statusCode, 404);
		});

		test("rejects unauthenticated requests", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "GET",
				url: `/api/reimbursements/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt`,
			});

			assert.strictEqual(response.statusCode, 401);
		});
	});

	describe("POST /api/reimbursements", () => {
		test("creates a signed storage upload URL for receipt uploads", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements/receipt-upload-url",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					receipt_filename: "receipt.pdf",
					receipt_mime_type: "application/pdf",
					receipt_size_bytes: 2048,
				}),
			});

			assert.strictEqual(response.statusCode, 200);
			const data = JSON.parse(response.payload);
			assert.strictEqual(data.bucket, "reimbursement-receipts");
			assert.match(data.path, new RegExp(`^${testUserIds.user}/`));
			assert.match(data.token, /^upload-token-/);
		});

		test("creates an authenticated reimbursement request", async () => {
			resetDatabase();
			const notifications: Array<Record<string, unknown>> = [];
			setReimbursementSlackNotifier(async (payload) => {
				notifications.push(payload);
			});

			try {
				const response = await app.inject({
					method: "POST",
					url: "/api/reimbursements",
					headers: {
						...authHeaders(testTokens.user),
						"content-type": "application/json",
					},
					payload: JSON.stringify({
						amount: 42.5,
						date: "2026-04-12",
						description: "Snacks for the onboarding workshop",
						department: "Community",
						submission_type: "reimbursement",
						payment_iban: "DE89370400440532013000",
						payment_bic: "COBADEFFXXX",
						receipt_filename: "receipt.pdf",
						receipt_mime_type: "application/pdf",
						receipt_base64: PDF_BASE64,
					}),
				});

				assert.strictEqual(response.statusCode, 201);
				const data = JSON.parse(response.payload);
				assert.strictEqual(data.user_id, testUserIds.user);
				assert.strictEqual(data.status, "requested");
				assert.strictEqual(data.approval_status, "pending");
				assert.strictEqual(data.payment_status, "to_be_paid");
				assert.strictEqual(data.payment_iban, "DE89370400440532013000");
				assert.strictEqual(data.payment_bic, "COBADEFFXXX");
				assert.doesNotMatch(JSON.stringify(data), /enc-v1:/);

				const stored = mockDatabase.reimbursements.find(
					(row) => row.id === data.id,
				);
				assert.ok(stored);
				assert.strictEqual(stored?.user_id, testUserIds.user);
				assert.match(String(stored?.payment_iban), /^enc-v1:/);
				assert.match(String(stored?.payment_bic), /^enc-v1:/);
				assert.strictEqual(stored?.receipt_base64, PDF_BASE64);
				assert.strictEqual(notifications.length, 1);
				assert.strictEqual(notifications[0].requestId, data.id);
				assert.strictEqual(notifications[0].department, "Community");
			} finally {
				resetSlackNotifier();
			}
		});

		test("creates a request from a stored receipt reference", async () => {
			resetDatabase();
			const storagePath = `${testUserIds.user}/receipt.pdf`;
			mockStorage.set(
				`reimbursement-receipts/${storagePath}`,
				Buffer.from(PDF_BASE64, "base64"),
			);

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					amount: 42.5,
					date: "2026-04-12",
					description: "Snacks for the onboarding workshop",
					department: "Community",
					submission_type: "reimbursement",
					payment_iban: "DE89370400440532013000",
					payment_bic: "COBADEFFXXX",
					receipt_filename: "receipt.pdf",
					receipt_mime_type: "application/pdf",
					receipt_storage_bucket: "reimbursement-receipts",
					receipt_storage_path: storagePath,
					receipt_size_bytes: 8,
				}),
			});

			assert.strictEqual(response.statusCode, 201);
			const data = JSON.parse(response.payload);
			const stored = mockDatabase.reimbursements.find(
				(row) => row.id === data.id,
			);
			assert.strictEqual(stored?.receipt_base64, null);
			assert.strictEqual(stored?.receipt_storage_path, storagePath);
			assert.strictEqual(
				stored?.receipt_storage_bucket,
				"reimbursement-receipts",
			);
		});

		test("looks up an ECB exchange rate for the form", async () => {
			clearEcbExchangeRateCache();
			globalThis.fetch = (async (input) => {
				assert.match(String(input), /EXR\/D\.USD\.EUR\.SP00\.A/);
				return new Response(
					[
						"KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS",
						"EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-04-10,1.0856,A",
					].join("\n"),
					{ status: 200 },
				);
			}) as typeof fetch;

			const response = await app.inject({
				method: "GET",
				url: "/api/reimbursements/exchange-rate?currency=USD&date=2026-04-11&amount=120",
				headers: authHeaders(testTokens.user),
			});

			assert.strictEqual(response.statusCode, 200);
			assert.deepStrictEqual(JSON.parse(response.payload), {
				currency: "USD",
				available: true,
				rate: 1.0856,
				rate_date: "2026-04-10",
				suggested_eur: 110.54,
			});
		});

		test("keeps the charged euro amount without an ECB rate for a reimbursement", async () => {
			resetDatabase();
			clearEcbExchangeRateCache();
			const notifications: Array<Record<string, unknown>> = [];
			setReimbursementSlackNotifier(async (payload) => {
				notifications.push(payload);
			});
			let rateLookups = 0;
			globalThis.fetch = (async () => {
				rateLookups += 1;
				return new Response("", { status: 500 });
			}) as typeof fetch;

			try {
				const response = await app.inject({
					method: "POST",
					url: "/api/reimbursements",
					headers: {
						...authHeaders(testTokens.user),
						"content-type": "application/json",
					},
					payload: JSON.stringify({
						amount: 100,
						receipt_amount: 120,
						receipt_currency: "USD",
						date: "2026-04-11",
						description: "US conference hotel",
						department: "Community",
						submission_type: "reimbursement",
						payment_iban: "DE89370400440532013000",
						payment_bic: "COBADEFFXXX",
						receipt_filename: "hotel.pdf",
						receipt_mime_type: "application/pdf",
						receipt_base64: PDF_BASE64,
					}),
				});

				assert.strictEqual(response.statusCode, 201);
				const data = JSON.parse(response.payload);
				assert.strictEqual(data.amount, 100);
				assert.strictEqual(data.receipt_amount, 120);
				assert.strictEqual(data.receipt_currency, "USD");
				assert.strictEqual(data.fx_rate, null);
				assert.strictEqual(data.fx_rate_date, null);
				assert.strictEqual(rateLookups, 0);
				assert.strictEqual(notifications[0]?.receiptAmount, 120);
				assert.strictEqual(notifications[0]?.receiptCurrency, "USD");
			} finally {
				resetSlackNotifier();
			}
		});

		test("stores the server-resolved ECB rate for a foreign-currency invoice", async () => {
			resetDatabase();
			clearEcbExchangeRateCache();
			const notifications: Array<Record<string, unknown>> = [];
			setReimbursementSlackNotifier(async (payload) => {
				notifications.push(payload);
			});
			globalThis.fetch = (async () =>
				new Response(
					[
						"KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS",
						"EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-04-10,1.0856,A",
					].join("\n"),
					{ status: 200 },
				)) as typeof fetch;

			try {
				const response = await app.inject({
					method: "POST",
					url: "/api/reimbursements",
					headers: {
						...authHeaders(testTokens.user),
						"content-type": "application/json",
					},
					payload: JSON.stringify({
						amount: 100,
						receipt_amount: 120,
						receipt_currency: "USD",
						date: "2026-04-11",
						description: "US conference invoice",
						department: "Community",
						submission_type: "invoice",
						payment_iban: "DE89370400440532013000",
						payment_bic: "COBADEFFXXX",
						receipt_filename: "hotel.pdf",
						receipt_mime_type: "application/pdf",
						receipt_base64: PDF_BASE64,
					}),
				});

				assert.strictEqual(response.statusCode, 201);
				const data = JSON.parse(response.payload);
				assert.strictEqual(data.amount, 100);
				assert.strictEqual(data.receipt_amount, 120);
				assert.strictEqual(data.receipt_currency, "USD");
				assert.strictEqual(data.fx_rate, 1.0856);
				assert.strictEqual(data.fx_rate_date, "2026-04-10");
				assert.strictEqual(notifications[0]?.receiptAmount, 120);
				assert.strictEqual(notifications[0]?.receiptCurrency, "USD");
			} finally {
				resetSlackNotifier();
			}
		});

		test("rejects a foreign currency without a receipt amount", async () => {
			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					amount: 100,
					receipt_currency: "USD",
					date: "2026-04-11",
					description: "US conference hotel",
					department: "Community",
					submission_type: "reimbursement",
					payment_iban: "DE89370400440532013000",
					payment_bic: "COBADEFFXXX",
					receipt_filename: "hotel.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});

			assert.strictEqual(response.statusCode, 400);
		});

		test("creates invoice requests with payout bank details", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					amount: 120,
					date: "2026-04-14",
					description: "External vendor invoice for workshop catering",
					department: "Legal & Finance",
					submission_type: "invoice",
					payment_iban: "DE89370400440532013000",
					payment_bic: "COBADEFFXXX",
					receipt_filename: "invoice.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});

			assert.strictEqual(response.statusCode, 201);
			const data = JSON.parse(response.payload);
			assert.strictEqual(data.submission_type, "invoice");
			const stored = mockDatabase.reimbursements.find(
				(row) => row.id === data.id,
			);
			assert.match(String(stored?.payment_iban), /^enc-v1:/);
			assert.match(String(stored?.payment_bic), /^enc-v1:/);
		});

		test("creates Vivid reimbursements without payout details", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements",
				headers: {
					...authHeaders(testTokens.admin),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					amount: 75,
					date: "2026-04-14",
					description: "Vivid event expense",
					department: "Community",
					submission_type: "vivid_reimbursement",
					receipt_filename: "vivid.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});

			assert.strictEqual(response.statusCode, 201);
			const data = JSON.parse(response.payload);
			assert.strictEqual(data.submission_type, "vivid_reimbursement");
			assert.strictEqual(data.payment_iban, null);
			assert.strictEqual(data.payment_bic, null);
			assert.strictEqual(data.payment_status, "not_required");
			const stored = mockDatabase.reimbursements.find(
				(row) => row.id === data.id,
			);
			assert.strictEqual(stored?.payment_iban, null);
			assert.strictEqual(stored?.payment_bic, null);
			assert.strictEqual(stored?.payment_status, "not_required");
		});

		test("allows active Team Leads to submit Vivid reimbursements", async () => {
			resetDatabase();
			const member = mockDatabase.members.find(
				(row) => row.user_id === testUserIds.user,
			);
			assert.ok(member);
			member.member_role = "Team Lead";

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					amount: 75,
					date: "2026-04-14",
					description: "Vivid event expense",
					department: "Community",
					submission_type: "vivid_reimbursement",
					receipt_filename: "vivid.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});

			assert.strictEqual(response.statusCode, 201);
		});

		test("rejects Vivid submissions from regular members or with payout details", async () => {
			resetDatabase();
			const forbidden = await app.inject({
				method: "POST",
				url: "/api/reimbursements",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					amount: 75,
					date: "2026-04-14",
					description: "Vivid event expense",
					department: "Community",
					submission_type: "vivid_reimbursement",
					receipt_filename: "vivid.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});
			assert.strictEqual(forbidden.statusCode, 403);

			const withIban = await app.inject({
				method: "POST",
				url: "/api/reimbursements",
				headers: {
					...authHeaders(testTokens.admin),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					amount: 75,
					date: "2026-04-14",
					description: "Vivid event expense",
					department: "Community",
					submission_type: "vivid_reimbursement",
					payment_iban: "DE89370400440532013000",
					receipt_filename: "vivid.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});
			assert.strictEqual(withIban.statusCode, 400);
			assert.match(
				JSON.parse(withIban.payload).error,
				/invalid iban|must not include/i,
			);
		});

		test("accepts concise request descriptions", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					amount: 32,
					date: "2026-04-14",
					description: "Workshop snacks",
					department: "Community",
					submission_type: "reimbursement",
					payment_iban: "DE89370400440532013000",
					payment_bic: "COBADEFFXXX",
					receipt_filename: "receipt.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});

			assert.strictEqual(response.statusCode, 201);
			const data = JSON.parse(response.payload);
			assert.strictEqual(data.description, "Workshop snacks");
		});

		test("rejects requests without payout bank details", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					amount: 30,
					date: "2026-04-14",
					description: "Workshop supplies",
					department: "Community",
					submission_type: "invoice",
					receipt_filename: "invoice.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});

			assert.strictEqual(response.statusCode, 400);
			const data = JSON.parse(response.payload);
			assert.match(data.error, /iban/i);
		});

		test("rejects requests without a receipt", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					amount: 30,
					date: "2026-04-14",
					description: "Workshop supplies",
					department: "Community",
					submission_type: "invoice",
					payment_iban: "DE89370400440532013000",
					payment_bic: "COBADEFFXXX",
				}),
			});

			assert.strictEqual(response.statusCode, 400);
			const data = JSON.parse(response.payload);
			assert.match(data.error, /receipt/i);
		});

		test("stores receipt data URLs as raw base64 payloads", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					amount: 41,
					date: "2026-04-15",
					description: "Vendor invoice for demo workshop materials",
					department: "Legal & Finance",
					submission_type: "invoice",
					payment_iban: "DE89370400440532013000",
					payment_bic: "COBADEFFXXX",
					receipt_filename: "invoice.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: `data:application/pdf;base64,${PDF_BASE64}`,
				}),
			});

			assert.strictEqual(response.statusCode, 201);
			const stored = mockDatabase.reimbursements.find((row) => {
				return row.description === "Vendor invoice for demo workshop materials";
			});
			assert.strictEqual(stored?.receipt_base64, PDF_BASE64);
		});
	});

	describe("POST /api/reimbursements/process-receipt", () => {
		test("normalizes PDF payloads and generates finance filenames", async () => {
			resetDatabase();
			delete process.env.OPENAI_API_KEY;

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements/process-receipt",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					fileBase64: `data:application/pdf;base64,${PDF_BASE64}`,
					filename: "original receipt.pdf",
					mimeType: "application/pdf",
					billingDate: "2026-04-12",
					personName: "Test User",
					description: "Workshop catering invoice",
				}),
			});

			assert.strictEqual(response.statusCode, 200);
			assert.deepStrictEqual(JSON.parse(response.payload), {
				pdfBase64: PDF_BASE64,
				generatedFilename: "120426_TestUser_Expense.pdf",
				originalFilename: "original receipt.pdf",
			});
		});

		test("converts JPG receipts to PDF payloads", async () => {
			resetDatabase();
			delete process.env.OPENAI_API_KEY;

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements/process-receipt",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					fileBase64: ONE_BY_ONE_JPEG_BASE64,
					filename: "receipt.jpg",
					mimeType: "image/jpeg",
					billingDate: "2026-04-12",
					personName: "Test User",
					description: "Workshop snacks",
				}),
			});

			assert.strictEqual(response.statusCode, 200);
			const data = JSON.parse(response.payload);
			assert.strictEqual(data.generatedFilename, "120426_TestUser_Expense.pdf");
			assert.strictEqual(data.originalFilename, "receipt.jpg");
			assert.match(
				Buffer.from(data.pdfBase64, "base64").toString("utf8", 0, 8),
				/^%PDF-1\./,
			);
		});

		test("rejects unauthenticated receipt processing", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements/process-receipt",
				headers: { "content-type": "application/json" },
				payload: JSON.stringify({
					fileBase64: PDF_BASE64,
					filename: "receipt.pdf",
					mimeType: "application/pdf",
					billingDate: "2026-04-12",
					personName: "Test User",
					description: "Workshop snacks",
				}),
			});

			assert.strictEqual(response.statusCode, 401);
		});
	});

	describe("POST /api/reimbursements/parse-receipt", () => {
		// Extraction drops dates older than two years, so a fixed date here
		// would start failing as time passes.
		const recentReceiptDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
			.toISOString()
			.slice(0, 10);

		async function parseReceiptWithModelIban(
			modelIban: string | null,
		): Promise<{ payment_iban: unknown; payment_bic: unknown }> {
			resetDatabase();
			process.env.OPENAI_API_KEY = "test-openai-key";
			globalThis.fetch = (async () =>
				new Response(
					JSON.stringify({
						choices: [
							{
								message: {
									content: JSON.stringify({
										amount: 12,
										date: recentReceiptDate,
										description: "Venue invoice",
										payment_iban: modelIban,
										payment_bic: "COBADEFFXXX",
									}),
								},
							},
						],
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				)) as typeof fetch;

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements/parse-receipt",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					receipt_filename: "invoice.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});

			assert.strictEqual(response.statusCode, 200);
			return JSON.parse(response.payload);
		}

		test("asks the model for the payee IBAN rather than the customer's", async () => {
			resetDatabase();
			process.env.OPENAI_API_KEY = "test-openai-key";
			let prompt = "";
			globalThis.fetch = (async (_input, init) => {
				const body = JSON.parse(String(init?.body)) as {
					messages: Array<{ content: Array<{ type: string; text?: string }> }>;
				};
				prompt =
					body.messages[0]?.content.find((part) => part.type === "text")
						?.text ?? "";
				return new Response(
					JSON.stringify({
						choices: [{ message: { content: JSON.stringify({}) } }],
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}) as typeof fetch;

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements/parse-receipt",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					receipt_filename: "invoice.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});

			assert.strictEqual(response.statusCode, 200);
			assert.match(prompt, /payment_iban: IBAN of the account .* paid to/);
			assert.match(prompt, /payee/);
			assert.match(prompt, /Ignore the customer's/);
		});

		test("normalizes lowercase, dashed, and labelled IBANs from the model", async () => {
			for (const modelIban of [
				"de89370400440532013000",
				"DE89-3704-0044-0532-0130-00",
				"IBAN: DE89 3704 0044 0532 0130 00",
				"iban de89 3704 0044 0532 0130 00",
			]) {
				const data = await parseReceiptWithModelIban(modelIban);
				assert.strictEqual(
					data.payment_iban,
					"DE89370400440532013000",
					`expected ${JSON.stringify(modelIban)} to normalize`,
				);
			}
		});

		test("drops a model IBAN that fails the checksum", async () => {
			const data = await parseReceiptWithModelIban(
				"DE89 3704 0044 0532 0130 01",
			);

			assert.strictEqual(data.payment_iban, null);
			assert.strictEqual(data.payment_bic, "COBADEFFXXX");
		});

		test("returns null when the model finds no usable IBAN", async () => {
			for (const modelIban of [null, "", "n/a", "IBAN:"]) {
				const data = await parseReceiptWithModelIban(modelIban);
				assert.strictEqual(
					data.payment_iban,
					null,
					`expected ${JSON.stringify(modelIban)} to yield null`,
				);
			}
		});

		test("extracts editable reimbursement fields from a receipt", async () => {
			resetDatabase();
			process.env.OPENAI_API_KEY = "test-openai-key";

			globalThis.fetch = (async (_input, init) => {
				const headers = init?.headers as Record<string, string>;
				assert.strictEqual(headers.Authorization, "Bearer test-openai-key");
				return new Response(
					JSON.stringify({
						choices: [
							{
								message: {
									content: JSON.stringify({
										amount: "42,50",
										date: recentReceiptDate,
										description: "Workshop snacks",
										payment_iban: "DE89 3704 0044 0532 0130 00",
										payment_bic: "cobadeffxxx",
									}),
								},
							},
						],
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}) as typeof fetch;

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements/parse-receipt",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					receipt_filename: "receipt.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});

			assert.strictEqual(response.statusCode, 200);
			const data = JSON.parse(response.payload);
			assert.strictEqual(data.amount, 42.5);
			assert.strictEqual(data.date, recentReceiptDate);
			assert.strictEqual(data.description, "Workshop snacks");
			assert.strictEqual(data.payment_iban, "DE89370400440532013000");
			assert.strictEqual(data.payment_bic, "COBADEFFXXX");
		});

		test("returns a graceful 502 when the OpenAI request times out or fails", async () => {
			resetDatabase();
			process.env.OPENAI_API_KEY = "test-openai-key";

			globalThis.fetch = (async () => {
				throw new DOMException("The operation was aborted.", "AbortError");
			}) as typeof fetch;

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements/parse-receipt",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					receipt_filename: "receipt.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});

			assert.strictEqual(response.statusCode, 502);
			const data = JSON.parse(response.payload);
			assert.match(data.error, /extraction service is unavailable/i);
			// The client adds "Fill the fields manually." itself; repeating it
			// here showed the instruction twice in the toast (#416).
			assert.doesNotMatch(data.error, /fill the fields manually/i);
		});

		test("requires receipt extraction to be configured", async () => {
			resetDatabase();
			delete process.env.OPENAI_API_KEY;

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements/parse-receipt",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					receipt_filename: "receipt.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});

			assert.strictEqual(response.statusCode, 503);
			const data = JSON.parse(response.payload);
			assert.match(data.error, /OPENAI_API_KEY/i);
		});

		test("accepts receipt payloads above Fastify's default body limit", async () => {
			resetDatabase();
			delete process.env.OPENAI_API_KEY;

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements/parse-receipt",
				headers: {
					...authHeaders(testTokens.user),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					receipt_filename: "receipt.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: "A".repeat(1_200_000),
				}),
			});

			assert.strictEqual(response.statusCode, 503);
			const data = JSON.parse(response.payload);
			assert.match(data.error, /OPENAI_API_KEY/i);
		});

		test("rejects unauthenticated parse requests", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements/parse-receipt",
				headers: { "content-type": "application/json" },
				payload: JSON.stringify({
					receipt_filename: "receipt.pdf",
					receipt_mime_type: "application/pdf",
					receipt_base64: PDF_BASE64,
				}),
			});

			assert.strictEqual(response.statusCode, 401);
		});
	});

	describe("finance reimbursement review routes", () => {
		test("requires Legal & Finance or admin access to list review requests", async () => {
			resetDatabase();

			const unauthenticated = await app.inject({
				method: "GET",
				url: "/api/reimbursements/review",
			});
			assert.strictEqual(unauthenticated.statusCode, 401);

			const regularUser = await app.inject({
				method: "GET",
				url: "/api/reimbursements/review",
				headers: authHeaders(testTokens.user),
			});
			assert.strictEqual(regularUser.statusCode, 403);
		});

		test("lets active Legal & Finance members review all reimbursement requests", async () => {
			resetDatabase();
			const adminRole = mockDatabase.user_roles.find(
				(row) => row.user_id === testUserIds.admin,
			);
			if (adminRole) {
				adminRole.role = "user";
			}

			const response = await app.inject({
				method: "GET",
				url: "/api/reimbursements/review",
				headers: authHeaders(testTokens.admin),
			});

			assert.strictEqual(response.statusCode, 200);
			const data = JSON.parse(response.payload);
			assert.deepStrictEqual(
				data.map((row: { id: string }) => row.id),
				[
					MOCK_OTHER_USER_REIMBURSEMENT_ID,
					MOCK_REIMBURSEMENT_NEWER_ID,
					MOCK_REIMBURSEMENT_OLDER_ID,
				],
			);
			assert.strictEqual(data[0].receipt_base64, undefined);
			assert.deepStrictEqual(
				{
					receipt_has_payload: data[0].receipt_has_payload,
					receipt_view_url: data[0].receipt_view_url,
					receipt_download_url: data[0].receipt_download_url,
				},
				{
					receipt_has_payload: true,
					receipt_view_url: `/api/reimbursements/review/${MOCK_OTHER_USER_REIMBURSEMENT_ID}/receipt`,
					receipt_download_url: `/api/reimbursements/review/${MOCK_OTHER_USER_REIMBURSEMENT_ID}/receipt?download=1`,
				},
			);
		});

		test("does not show requester bank name when request payout details differ", async () => {
			resetDatabase();
			const request = mockDatabase.reimbursements.find(
				(row) => row.id === MOCK_REIMBURSEMENT_OLDER_ID,
			);
			if (request) {
				request.payment_iban = "DE12500105170648489890";
				request.payment_bic = "INGDDEFFXXX";
			}

			const response = await app.inject({
				method: "GET",
				url: "/api/reimbursements/review",
				headers: authHeaders(testTokens.admin),
			});

			assert.strictEqual(response.statusCode, 200);
			const data = JSON.parse(response.payload);
			const reviewedRequest = data.find(
				(row: { id: string }) => row.id === MOCK_REIMBURSEMENT_OLDER_ID,
			);
			assert.strictEqual(reviewedRequest.bank_name, null);
			assert.strictEqual(
				reviewedRequest.payment_iban,
				"DE12500105170648489890",
			);
			assert.strictEqual(reviewedRequest.payment_bic, "INGDDEFFXXX");
		});

		test("reports BuchhaltungsButler availability separately from the review list", async () => {
			resetDatabase();
			delete process.env.BUCHHALTUNGSBUTLER_API_CLIENT;
			delete process.env.BUCHHALTUNGSBUTLER_API_SECRET;
			delete process.env.BUCHHALTUNGSBUTLER_API_KEY;
			delete process.env.BUCHHALTUNGSBUTLER_SYNC_ENABLED;

			const disabledResponse = await app.inject({
				method: "GET",
				url: "/api/reimbursements/review/integrations",
				headers: authHeaders(testTokens.admin),
			});

			assert.strictEqual(disabledResponse.statusCode, 200);
			assert.deepStrictEqual(
				JSON.parse(disabledResponse.payload).buchhaltungsbutler,
				{
					sync_enabled: false,
					configured: false,
					available: false,
					unavailable_reason: "disabled",
				},
			);

			process.env.BUCHHALTUNGSBUTLER_API_CLIENT = "client-id";
			process.env.BUCHHALTUNGSBUTLER_API_SECRET = "client-secret";
			process.env.BUCHHALTUNGSBUTLER_API_KEY = "customer-key";
			process.env.BUCHHALTUNGSBUTLER_SYNC_ENABLED = "true";

			const enabledResponse = await app.inject({
				method: "GET",
				url: "/api/reimbursements/review/integrations",
				headers: authHeaders(testTokens.admin),
			});

			assert.strictEqual(enabledResponse.statusCode, 200);
			assert.deepStrictEqual(
				JSON.parse(enabledResponse.payload).buchhaltungsbutler,
				{
					sync_enabled: true,
					configured: true,
					available: true,
					unavailable_reason: null,
				},
			);
		});

		test("lets reviewers view and download receipt files", async () => {
			resetDatabase();

			const inline = await app.inject({
				method: "GET",
				url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt`,
				headers: authHeaders(testTokens.admin),
			});

			assert.strictEqual(inline.statusCode, 200);
			assert.strictEqual(inline.headers["content-type"], "application/pdf");
			assert.strictEqual(
				inline.headers["content-disposition"],
				'inline; filename="older.pdf"',
			);
			assert.strictEqual(inline.rawPayload.toString("utf8"), "%PDF-1.4");

			const download = await app.inject({
				method: "GET",
				url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt?download=1`,
				headers: authHeaders(testTokens.admin),
			});

			assert.strictEqual(download.statusCode, 200);
			assert.strictEqual(
				download.headers["content-disposition"],
				'attachment; filename="older.pdf"',
			);
		});

		test("redirects storage-backed receipt downloads to signed URLs", async () => {
			resetDatabase();
			const request = mockDatabase.reimbursements.find(
				(row) => row.id === MOCK_REIMBURSEMENT_OLDER_ID,
			);
			assert.ok(request);
			request.receipt_base64 = null;
			request.receipt_storage_bucket = "reimbursement-receipts";
			request.receipt_storage_path = `${testUserIds.user}/older.pdf`;
			mockStorage.set(
				`reimbursement-receipts/${request.receipt_storage_path}`,
				Buffer.from(PDF_BASE64, "base64"),
			);

			const response = await app.inject({
				method: "GET",
				url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt?download=1`,
				headers: authHeaders(testTokens.admin),
			});

			assert.strictEqual(response.statusCode, 302);
			assert.match(
				String(response.headers.location),
				/^https:\/\/mock-storage\.local\/reimbursement-receipts\//,
			);
			assert.match(String(response.headers.location), /download=older\.pdf/);
		});

		test("lets reviewers bulk download selected receipts", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "POST",
				url: "/api/reimbursements/review/receipts/bulk-download",
				headers: {
					...authHeaders(testTokens.admin),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					request_ids: [
						MOCK_REIMBURSEMENT_OLDER_ID,
						MOCK_REIMBURSEMENT_NEWER_ID,
					],
				}),
			});

			assert.strictEqual(response.statusCode, 200);
			assert.strictEqual(response.headers["content-type"], "application/zip");
			const zip = await JSZip.loadAsync(response.rawPayload);
			assert.deepStrictEqual(Object.keys(zip.files).sort(), [
				`${MOCK_REIMBURSEMENT_OLDER_ID}_older.pdf`,
				`${MOCK_REIMBURSEMENT_NEWER_ID}_newer.pdf`,
			]);
		});

		for (const submissionType of ["reimbursement", "vivid_reimbursement"]) {
			test(`syncs approved ${submissionType} requests to BuchhaltungsButler`, async () => {
				resetDatabase();
				const expense = mockDatabase.reimbursements.find(
					(row) => row.id === MOCK_REIMBURSEMENT_NEWER_ID,
				);
				assert.ok(expense);
				expense.submission_type = submissionType;
				if (submissionType === "vivid_reimbursement") {
					expense.payment_iban = null;
					expense.payment_bic = null;
					expense.payment_status = "not_required";
				}
				process.env.BUCHHALTUNGSBUTLER_API_CLIENT = "client-id";
				process.env.BUCHHALTUNGSBUTLER_API_SECRET = "client-secret";
				process.env.BUCHHALTUNGSBUTLER_API_KEY = "customer-key";
				process.env.BUCHHALTUNGSBUTLER_API_BASE_URL = "https://bb.test/api/v1";
				process.env.BUCHHALTUNGSBUTLER_SYNC_ENABLED = "true";

				const requests: Array<{ url: string; body: URLSearchParams }> = [];
				globalThis.fetch = (async (input, init) => {
					const url = String(input);
					const body = new URLSearchParams(String(init?.body ?? ""));
					requests.push({ url, body });
					assert.strictEqual(
						(init?.headers as Record<string, string>).Authorization,
						`Basic ${Buffer.from("client-id:client-secret").toString("base64")}`,
					);
					assert.strictEqual(body.get("api_key"), "customer-key");

					if (url.endsWith("/receipts/upload")) {
						assert.strictEqual(body.get("file"), PDF_BASE64);
						assert.strictEqual(body.get("file_name"), "newer.pdf");
						assert.strictEqual(body.get("type"), "invoice inbound");
						assert.strictEqual(body.get("date"), "2026-04-12");
						assert.strictEqual(body.get("amount"), "80.00");
						assert.strictEqual(body.get("currency"), "EUR");
						return new Response(
							JSON.stringify({
								success: true,
								message: "",
								id_by_customer: "321",
								filename: "receipt321",
							}),
							{ status: 200, headers: { "content-type": "application/json" } },
						);
					}

					assert.ok(url.endsWith("/comments/add"));
					assert.strictEqual(body.get("receipt_id_by_customer"), "321");
					assert.match(
						body.get("comment_text") ?? "",
						/Member Manager request/,
					);
					return new Response(JSON.stringify({ success: true, message: "" }), {
						status: 200,
						headers: { "content-type": "application/json" },
					});
				}) as typeof fetch;

				const response = await app.inject({
					method: "POST",
					url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_NEWER_ID}/buchhaltungsbutler-sync`,
					headers: {
						...authHeaders(testTokens.admin),
						"content-type": "application/json",
					},
					payload: JSON.stringify({}),
				});

				assert.strictEqual(response.statusCode, 200);
				const data = JSON.parse(response.payload);
				assert.strictEqual(data.receipt_base64, undefined);
				assert.strictEqual(data.bb_sync_status, "synced");
				assert.strictEqual(data.bb_receipt_id_by_customer, "321");
				assert.strictEqual(data.bb_receipt_filename, "receipt321");
				assert.strictEqual(data.bb_sync_attempts, 1);
				assert.strictEqual(requests.length, 2);

				const second = await app.inject({
					method: "POST",
					url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_NEWER_ID}/buchhaltungsbutler-sync`,
					headers: {
						...authHeaders(testTokens.admin),
						"content-type": "application/json",
					},
					payload: JSON.stringify({}),
				});

				assert.strictEqual(second.statusCode, 200);
				assert.strictEqual(requests.length, 2);
				if (submissionType === "vivid_reimbursement") {
					assert.strictEqual(data.payment_status, "not_required");
					assert.strictEqual(data.payment_iban, null);
					assert.strictEqual(data.payment_bic, null);
				}
			});
		}

		test("short-circuits in-flight BuchhaltungsButler sync attempts", async () => {
			resetDatabase();
			const request = mockDatabase.reimbursements.find(
				(row) => row.id === MOCK_REIMBURSEMENT_NEWER_ID,
			);
			assert.ok(request);
			request.bb_sync_status = "pending";
			request.bb_sync_attempts = 1;
			request.bb_last_sync_attempt_at = new Date().toISOString();

			globalThis.fetch = (async () => {
				throw new Error("BuchhaltungsButler should not be called");
			}) as typeof fetch;

			const response = await app.inject({
				method: "POST",
				url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_NEWER_ID}/buchhaltungsbutler-sync`,
				headers: {
					...authHeaders(testTokens.admin),
					"content-type": "application/json",
				},
				payload: JSON.stringify({}),
			});

			assert.strictEqual(response.statusCode, 200);
			const data = JSON.parse(response.payload);
			assert.strictEqual(data.bb_sync_status, "pending");
			assert.strictEqual(data.bb_sync_attempts, 1);
		});

		test("rejects BuchhaltungsButler sync when disabled", async () => {
			resetDatabase();
			process.env.BUCHHALTUNGSBUTLER_API_CLIENT = "client-id";
			process.env.BUCHHALTUNGSBUTLER_API_SECRET = "client-secret";
			process.env.BUCHHALTUNGSBUTLER_API_KEY = "customer-key";
			process.env.BUCHHALTUNGSBUTLER_API_BASE_URL = "https://bb.test/api/v1";
			delete process.env.BUCHHALTUNGSBUTLER_SYNC_ENABLED;

			globalThis.fetch = (async () => {
				throw new Error("BuchhaltungsButler should not be called");
			}) as typeof fetch;

			const response = await app.inject({
				method: "POST",
				url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_NEWER_ID}/buchhaltungsbutler-sync`,
				headers: {
					...authHeaders(testTokens.admin),
					"content-type": "application/json",
				},
				payload: JSON.stringify({}),
			});

			assert.strictEqual(response.statusCode, 503);
			assert.match(JSON.parse(response.payload).error, /disabled/i);
		});

		test("rejects BuchhaltungsButler sync for unapproved requests", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "POST",
				url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}/buchhaltungsbutler-sync`,
				headers: {
					...authHeaders(testTokens.admin),
					"content-type": "application/json",
				},
				payload: JSON.stringify({}),
			});

			assert.strictEqual(response.statusCode, 409);
		});

		test("returns 404 for a non-uuid reviewer receipt id without querying the database", async () => {
			resetDatabase();
			mockSupabaseErrors.tables.reimbursements = {
				message: 'invalid input syntax for type uuid: "not-a-uuid"',
			};

			const response = await app.inject({
				method: "GET",
				url: "/api/reimbursements/review/not-a-uuid/receipt",
				headers: authHeaders(testTokens.admin),
			});

			assert.strictEqual(response.statusCode, 404);
			assert.deepStrictEqual(JSON.parse(response.payload), {
				error: "Receipt not found",
			});
		});

		test("protects reviewer receipt files", async () => {
			resetDatabase();

			const unauthenticated = await app.inject({
				method: "GET",
				url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt`,
			});
			assert.strictEqual(unauthenticated.statusCode, 401);

			const regularUser = await app.inject({
				method: "GET",
				url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt`,
				headers: authHeaders(testTokens.user),
			});
			assert.strictEqual(regularUser.statusCode, 403);
		});

		test("returns not found when a receipt payload is missing", async () => {
			resetDatabase();
			const request = mockDatabase.reimbursements.find(
				(row) => row.id === MOCK_REIMBURSEMENT_OLDER_ID,
			);
			if (request) {
				request.receipt_base64 = null;
			}

			const response = await app.inject({
				method: "GET",
				url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}/receipt`,
				headers: authHeaders(testTokens.admin),
			});

			assert.strictEqual(response.statusCode, 404);
		});

		test("lets reviewers approve, reject, and mark requests paid", async () => {
			resetDatabase();
			const notifications: Array<Record<string, unknown>> = [];
			setReimbursementStatusSlackNotifier(async (payload) => {
				notifications.push(payload);
			});

			try {
				const approveOnce = () =>
					app.inject({
						method: "PATCH",
						url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}`,
						headers: {
							...authHeaders(testTokens.admin),
							"content-type": "application/json",
						},
						payload: JSON.stringify({ action: "approve" }),
					});
				const findOlder = () =>
					mockDatabase.reimbursements.find(
						(row) => row.id === MOCK_REIMBURSEMENT_OLDER_ID,
					);

				// First click: only a first approval, still pending, no notification.
				const firstApprove = await approveOnce();
				assert.strictEqual(firstApprove.statusCode, 200);
				assert.strictEqual(findOlder()?.approval_status, "pending");
				assert.ok(findOlder()?.first_approved_at);
				assert.ok(findOlder()?.first_approved_by);
				assert.strictEqual(notifications.length, 0);

				const markPaidTooEarly = await app.inject({
					method: "PATCH",
					url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}`,
					headers: {
						...authHeaders(testTokens.admin),
						"content-type": "application/json",
					},
					payload: JSON.stringify({ action: "mark_paid" }),
				});
				assert.strictEqual(markPaidTooEarly.statusCode, 409);

				// Second click: the final approval, as before.
				const approve = await approveOnce();
				assert.strictEqual(approve.statusCode, 200);
				assert.strictEqual(findOlder()?.approval_status, "approved");

				const markPaid = await app.inject({
					method: "PATCH",
					url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}`,
					headers: {
						...authHeaders(testTokens.admin),
						"content-type": "application/json",
					},
					payload: JSON.stringify({ action: "mark_paid" }),
				});
				assert.strictEqual(markPaid.statusCode, 200);
				const paidRequest = mockDatabase.reimbursements.find(
					(row) => row.id === MOCK_REIMBURSEMENT_OLDER_ID,
				);
				assert.strictEqual(paidRequest?.payment_status, "paid");
				assert.strictEqual(paidRequest?.status, "paid");

				const reject = await app.inject({
					method: "PATCH",
					url: `/api/reimbursements/review/${MOCK_OTHER_USER_REIMBURSEMENT_ID}`,
					headers: {
						...authHeaders(testTokens.admin),
						"content-type": "application/json",
					},
					payload: JSON.stringify({
						action: "reject",
						rejection_reason: "Receipt is missing required finance details",
					}),
				});
				assert.strictEqual(reject.statusCode, 200);
				const rejectedRequest = mockDatabase.reimbursements.find(
					(row) => row.id === MOCK_OTHER_USER_REIMBURSEMENT_ID,
				);
				assert.strictEqual(rejectedRequest?.approval_status, "not_approved");
				assert.strictEqual(rejectedRequest?.status, "rejected");
				assert.strictEqual(
					rejectedRequest?.rejection_reason,
					"Receipt is missing required finance details",
				);

				assert.deepStrictEqual(
					notifications.map((notification) => ({
						requestId: notification.requestId,
						requesterEmail: notification.requesterEmail,
						statusType: notification.statusType,
						statusValue: notification.statusValue,
						rejectionReason: notification.rejectionReason,
					})),
					[
						{
							requestId: MOCK_REIMBURSEMENT_OLDER_ID,
							requesterEmail: "user@test.com",
							statusType: "approval",
							statusValue: "approved",
							rejectionReason: undefined,
						},
						{
							requestId: MOCK_REIMBURSEMENT_OLDER_ID,
							requesterEmail: "user@test.com",
							statusType: "payment",
							statusValue: "paid",
							rejectionReason: undefined,
						},
						{
							requestId: MOCK_OTHER_USER_REIMBURSEMENT_ID,
							requesterEmail: "other@test.com",
							statusType: "approval",
							statusValue: "not_approved",
							rejectionReason: "Receipt is missing required finance details",
						},
					],
				);
			} finally {
				resetSlackNotifier();
			}
		});

		test("refuses to approve a rejected request", async () => {
			resetDatabase();
			const row = mockDatabase.reimbursements.find(
				(candidate) => candidate.id === MOCK_REIMBURSEMENT_OLDER_ID,
			);
			assert.ok(row);
			Object.assign(row, {
				approval_status: "not_approved",
				status: "rejected",
			});

			const response = await app.inject({
				method: "PATCH",
				url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}`,
				headers: {
					...authHeaders(testTokens.admin),
					"content-type": "application/json",
				},
				payload: JSON.stringify({ action: "approve" }),
			});

			assert.strictEqual(response.statusCode, 409);
			assert.strictEqual(row.approval_status, "not_approved");
			assert.strictEqual(row.first_approved_at ?? null, null);
		});

		test("refuses to reject an approved or paid request", async () => {
			for (const state of [
				{ approval_status: "approved", status: "requested" },
				{ approval_status: "approved", status: "paid", payment_status: "paid" },
			]) {
				resetDatabase();
				const row = mockDatabase.reimbursements.find(
					(candidate) => candidate.id === MOCK_REIMBURSEMENT_OLDER_ID,
				);
				assert.ok(row);
				Object.assign(row, state);

				const response = await app.inject({
					method: "PATCH",
					url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}`,
					headers: {
						...authHeaders(testTokens.admin),
						"content-type": "application/json",
					},
					payload: JSON.stringify({
						action: "reject",
						rejection_reason: "Too late",
					}),
				});

				assert.strictEqual(response.statusCode, 409);
				const stored = mockDatabase.reimbursements.find(
					(candidate) => candidate.id === MOCK_REIMBURSEMENT_OLDER_ID,
				);
				assert.strictEqual(stored?.approval_status, "approved");
				assert.strictEqual(stored?.status, state.status);
				assert.strictEqual(stored?.rejection_reason ?? null, null);
			}
		});

		test("still rejects a request that has only its first approval", async () => {
			resetDatabase();
			const row = mockDatabase.reimbursements.find(
				(candidate) => candidate.id === MOCK_REIMBURSEMENT_OLDER_ID,
			);
			assert.ok(row);
			Object.assign(row, {
				approval_status: "pending",
				first_approved_at: "2026-10-01T00:00:00.000Z",
				first_approved_by: "reviewer-a",
			});

			const response = await app.inject({
				method: "PATCH",
				url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}`,
				headers: {
					...authHeaders(testTokens.admin),
					"content-type": "application/json",
				},
				payload: JSON.stringify({
					action: "reject",
					rejection_reason: "Second reviewer disagrees",
				}),
			});

			assert.strictEqual(response.statusCode, 200);
			const updated = mockDatabase.reimbursements.find(
				(candidate) => candidate.id === MOCK_REIMBURSEMENT_OLDER_ID,
			);
			assert.strictEqual(updated?.approval_status, "not_approved");
			assert.strictEqual(updated?.status, "rejected");
		});

		test("records only one first approval when two reviewers click at once", async () => {
			resetDatabase();
			const results = await Promise.allSettled([
				approveReimbursementRequest({
					requestId: MOCK_REIMBURSEMENT_OLDER_ID,
					reviewerUserId: "reviewer-a",
				}),
				approveReimbursementRequest({
					requestId: MOCK_REIMBURSEMENT_OLDER_ID,
					reviewerUserId: "reviewer-b",
				}),
			]);

			const row = mockDatabase.reimbursements.find(
				(candidate) => candidate.id === MOCK_REIMBURSEMENT_OLDER_ID,
			);
			// The second click lost the race instead of becoming the final approval.
			assert.strictEqual(row?.approval_status, "pending");
			assert.deepStrictEqual(results.map((result) => result.status).sort(), [
				"fulfilled",
				"rejected",
			]);
			// The winner keeps its attribution; the loser didn't overwrite it.
			const fulfilled = results.find((result) => result.status === "fulfilled");
			const winner = (
				fulfilled as PromiseFulfilledResult<Record<string, unknown>>
			).value;
			assert.ok(row?.first_approved_by);
			assert.strictEqual(row?.first_approved_by, winner.first_approved_by);
			assert.strictEqual(row?.first_approved_at, winner.first_approved_at);
			const rejected = results.find((result) => result.status === "rejected");
			assert.match(
				String((rejected as PromiseRejectedResult).reason?.message),
				/Someone else just reviewed this request/,
			);
		});

		test("lets reviewers change reimbursement departments", async () => {
			resetDatabase();

			const response = await app.inject({
				method: "PATCH",
				url: `/api/reimbursements/review/${MOCK_REIMBURSEMENT_OLDER_ID}`,
				headers: {
					...authHeaders(testTokens.admin),
					"content-type": "application/json",
				},
				payload: JSON.stringify({ department: "Makeathon" }),
			});

			assert.strictEqual(response.statusCode, 200);
			assert.strictEqual(
				mockDatabase.reimbursements.find(
					(row) => row.id === MOCK_REIMBURSEMENT_OLDER_ID,
				)?.department,
				"Makeathon",
			);
		});

		test("blocks marking Vivid reimbursements as paid", async () => {
			resetDatabase();
			mockDatabase.reimbursements.push({
				id: "vivid-reimbursement",
				user_id: testUserIds.user,
				amount: 100,
				date: "2026-04-12",
				description: "Vivid event expense",
				department: "Community",
				submission_type: "vivid_reimbursement",
				payment_iban: null,
				payment_bic: null,
				receipt_filename: "vivid.pdf",
				receipt_mime_type: "application/pdf",
				receipt_base64: PDF_BASE64,
				status: "requested",
				approval_status: "approved",
				payment_status: "not_required",
				rejection_reason: null,
			});

			const response = await app.inject({
				method: "PATCH",
				url: "/api/reimbursements/review/vivid-reimbursement",
				headers: {
					...authHeaders(testTokens.admin),
					"content-type": "application/json",
				},
				payload: JSON.stringify({ action: "mark_paid" }),
			});

			assert.strictEqual(response.statusCode, 409);
			assert.match(
				JSON.parse(response.payload).error,
				/do not require payment/i,
			);
			const request = mockDatabase.reimbursements.find(
				(row) => row.id === "vivid-reimbursement",
			);
			assert.strictEqual(request?.status, "requested");
			assert.strictEqual(request?.payment_status, "not_required");
		});

		test("summarizes finance review essentials for reviewers", async () => {
			resetDatabase();
			const currentMonth = new Date().toISOString().slice(0, 10);
			const paidRequest = mockDatabase.reimbursements.find(
				(row) => row.id === MOCK_REIMBURSEMENT_NEWER_ID,
			);
			if (paidRequest) {
				paidRequest.status = "paid";
				paidRequest.payment_status = "paid";
				paidRequest.date = currentMonth;
			}

			const response = await app.inject({
				method: "GET",
				url: "/api/reimbursements/summary",
				headers: authHeaders(testTokens.admin),
			});

			assert.strictEqual(response.statusCode, 200);
			assert.deepStrictEqual(JSON.parse(response.payload), {
				total_requests: 3,
				total_amount: 117.5,
				pending_approval_count: 2,
				approved_unpaid_count: 0,
				paid_this_month_amount: 80,
			});
		});

		test("keeps Vivid expenses in totals but excludes them from payout metrics", async () => {
			resetDatabase();
			mockDatabase.reimbursements.push({
				id: "vivid-reimbursement",
				user_id: testUserIds.user,
				amount: 100,
				date: new Date().toISOString().slice(0, 10),
				description: "Vivid event expense",
				department: "Community",
				submission_type: "vivid_reimbursement",
				status: "requested",
				approval_status: "approved",
				payment_status: "not_required",
			});

			const response = await app.inject({
				method: "GET",
				url: "/api/reimbursements/summary",
				headers: authHeaders(testTokens.admin),
			});

			assert.strictEqual(response.statusCode, 200);
			assert.deepStrictEqual(JSON.parse(response.payload), {
				total_requests: 4,
				total_amount: 217.5,
				pending_approval_count: 2,
				approved_unpaid_count: 1,
				paid_this_month_amount: 0,
			});
		});

		test("requires Legal & Finance or admin access for finance summary", async () => {
			resetDatabase();

			const unauthenticated = await app.inject({
				method: "GET",
				url: "/api/reimbursements/summary",
			});
			assert.strictEqual(unauthenticated.statusCode, 401);

			const regularUser = await app.inject({
				method: "GET",
				url: "/api/reimbursements/summary",
				headers: authHeaders(testTokens.user),
			});
			assert.strictEqual(regularUser.statusCode, 403);
		});
	});
});
