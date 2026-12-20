import { describe, expect, it } from "vitest";
import {
	buildAmountPayload,
	buildEditValues,
	canResubmitRequest,
	defaultValues,
	type FormValues,
	formatAmount,
	formatDate,
	formatFxSuggestionNote,
	formatReimbursementAmount,
	getErrorMessage,
	getForeignCurrencyGuide,
	getRequestTypeLabel,
	getStatusLabel,
	readFileAsBase64,
	resolveParsedReceiptCurrency,
	sortRequestsByDateDesc,
	usesEcbSuggestion,
	validateForm,
} from "./reimbursementSubmitUtils";
import type { ReimbursementRequest } from "./reimbursementTypes";

function makeRequest(
	overrides: Partial<ReimbursementRequest> = {},
): ReimbursementRequest {
	return {
		id: "req-1",
		user_id: "user-1",
		amount: 10,
		date: "2026-04-12",
		description: "Test",
		department: "Community",
		submission_type: "reimbursement",
		status: "requested",
		approval_status: "pending",
		payment_status: "to_be_paid",
		...overrides,
	};
}

describe("canResubmitRequest", () => {
	it("allows only rejected requests", () => {
		expect(
			canResubmitRequest(
				makeRequest({ approval_status: "not_approved", status: "rejected" }),
			),
		).toBe(true);
		expect(canResubmitRequest(makeRequest())).toBe(false);
		expect(
			canResubmitRequest(makeRequest({ approval_status: "approved" })),
		).toBe(false);
	});

	it("keeps older rejected rows closed once they were paid or booked", () => {
		const rejected = {
			approval_status: "not_approved" as const,
			status: "rejected" as const,
		};
		expect(
			canResubmitRequest(makeRequest({ ...rejected, payment_status: "paid" })),
		).toBe(false);
		expect(
			canResubmitRequest(
				makeRequest({ ...rejected, bb_sync_status: "synced" }),
			),
		).toBe(false);
		expect(
			canResubmitRequest(
				makeRequest({ ...rejected, bb_receipt_id_by_customer: "MM-0001" }),
			),
		).toBe(false);
	});
});

describe("buildEditValues", () => {
	it("starts from what was submitted and marks the receipt as kept", () => {
		const values = buildEditValues(
			makeRequest({
				amount: 42.5,
				payment_iban: "DE89370400440532013000",
				payment_bic: "COBADEFFXXX",
				receipt_filename: "receipt.pdf",
				receipt_mime_type: "application/pdf",
			}),
		);

		expect(values).toEqual({
			submissionType: "reimbursement",
			amount: "42.5",
			currency: "EUR",
			amountEur: "",
			date: "2026-04-12",
			description: "Test",
			department: "Community",
			paymentIban: "DE89370400440532013000",
			paymentBic: "COBADEFFXXX",
			receipt: {
				fileName: "receipt.pdf",
				mimeType: "application/pdf",
				sizeBytes: 0,
				storageBucket: "",
				storagePath: "",
				existing: true,
			},
		});
		// A kept receipt satisfies the form's receipt requirement.
		expect(validateForm(values).receiptFile).toBeUndefined();
	});

	it("leaves payout blank for Vivid and asks for a receipt when none is attached", () => {
		const values = buildEditValues(
			makeRequest({
				submission_type: "vivid_reimbursement",
				payment_iban: "DE89370400440532013000",
				receipt_filename: null,
			}),
		);

		expect(values.paymentIban).toBe("");
		expect(values.paymentBic).toBe("");
		expect(values.receipt).toBeNull();
		expect(validateForm(values).receiptFile).toBe("Attach a receipt.");
	});
});

describe("getErrorMessage", () => {
	it("returns the Error message", () => {
		expect(getErrorMessage(new Error("boom"))).toBe("boom");
	});

	it("falls back to Unknown error for non-Error values", () => {
		expect(getErrorMessage("nope")).toBe("Unknown error");
		expect(getErrorMessage(undefined)).toBe("Unknown error");
	});
});

describe("formatDate", () => {
	it("formats an ISO date in en-GB short format", () => {
		expect(formatDate("2026-04-12")).toBe("12 Apr 2026");
	});

	it("returns No date for an empty value", () => {
		expect(formatDate("")).toBe("No date");
	});
});

describe("formatAmount", () => {
	it("formats a number as EUR currency", () => {
		expect(formatAmount(42.5).replace(/ /g, " ")).toBe("42,50 €");
	});
});

describe("getStatusLabel", () => {
	it("marks a first approval until the final one", () => {
		expect(
			getStatusLabel(
				makeRequest({ first_approved_at: "2026-10-17T10:00:00Z" }),
			),
		).toBe("First approved");
		expect(
			getStatusLabel(
				makeRequest({
					approval_status: "approved",
					first_approved_at: "2026-10-17T10:00:00Z",
				}),
			),
		).toBe("Approved");
	});

	it("prioritises not_approved", () => {
		expect(
			getStatusLabel(makeRequest({ approval_status: "not_approved" })),
		).toBe("Not approved");
	});

	it("returns Paid when status or payment_status is paid", () => {
		expect(getStatusLabel(makeRequest({ status: "paid" }))).toBe("Paid");
		expect(getStatusLabel(makeRequest({ payment_status: "paid" }))).toBe(
			"Paid",
		);
	});

	it("returns Approved for approved approval_status", () => {
		expect(getStatusLabel(makeRequest({ approval_status: "approved" }))).toBe(
			"Approved",
		);
	});

	it("defaults to Pending", () => {
		expect(getStatusLabel(makeRequest())).toBe("Pending");
	});

	it("labels Vivid requests as requiring no payment", () => {
		expect(
			getStatusLabel(
				makeRequest({
					submission_type: "vivid_reimbursement",
					approval_status: "approved",
					payment_status: "not_required",
				}),
			),
		).toBe("No payment required");
	});
});

describe("getRequestTypeLabel", () => {
	it("labels invoices and reimbursements", () => {
		expect(
			getRequestTypeLabel(makeRequest({ submission_type: "invoice" })),
		).toBe("Invoice");
		expect(
			getRequestTypeLabel(makeRequest({ submission_type: "reimbursement" })),
		).toBe("Reimbursement");
		expect(
			getRequestTypeLabel(
				makeRequest({ submission_type: "vivid_reimbursement" }),
			),
		).toBe("Vivid Reimbursement");
	});
});

describe("sortRequestsByDateDesc", () => {
	it("sorts newest created_at first and is non-mutating", () => {
		const older = makeRequest({
			id: "older",
			created_at: "2026-04-14T10:00:00Z",
		});
		const newer = makeRequest({
			id: "newer",
			created_at: "2026-04-20T10:00:00Z",
		});
		const input = [older, newer];
		const sorted = sortRequestsByDateDesc(input);

		expect(sorted.map((request) => request.id)).toEqual(["newer", "older"]);
		expect(input.map((request) => request.id)).toEqual(["older", "newer"]);
	});

	it("falls back to date and treats invalid dates as 0", () => {
		const noCreated = makeRequest({
			id: "no-created",
			created_at: undefined,
			date: "2026-05-01",
		});
		const invalid = makeRequest({
			id: "invalid",
			created_at: undefined,
			date: "not-a-date",
		});
		const sorted = sortRequestsByDateDesc([invalid, noCreated]);

		expect(sorted.map((request) => request.id)).toEqual([
			"no-created",
			"invalid",
		]);
	});
});

describe("readFileAsBase64", () => {
	it("strips the data-url prefix", async () => {
		const file = new File(["hello"], "hello.txt", { type: "text/plain" });
		const base64 = await readFileAsBase64(file);

		expect(base64).toBe(btoa("hello"));
	});
});

describe("validateForm", () => {
	function values(overrides: Partial<FormValues> = {}): FormValues {
		return {
			...defaultValues,
			amount: "10",
			date: "2026-04-12",
			description: "Snacks",
			department: "Community",
			paymentIban: "DE89370400440532013000",
			paymentBic: "COBADEFFXXX",
			receipt: {
				fileName: "r.pdf",
				mimeType: "application/pdf",
				sizeBytes: 123,
				storageBucket: "reimbursement-receipts",
				storagePath: "user-123/r.pdf",
			},
			...overrides,
		};
	}

	it("returns no errors for a complete form", () => {
		expect(validateForm(values())).toEqual({});
	});

	it("flags every missing field", () => {
		const errors = validateForm(
			values({
				amount: "0",
				date: "",
				description: "   ",
				department: "",
				paymentIban: " ",
				paymentBic: "",
				receipt: null,
			}),
		);

		expect(errors).toEqual({
			amount: "Enter a positive amount.",
			date: "Select the expense date.",
			description: "Describe what this request is for.",
			department: "Select a department.",
			receiptFile: "Attach a receipt.",
			paymentIban: "IBAN is required.",
			paymentBic: "BIC is required.",
		});
	});

	it("rejects non-numeric amounts", () => {
		expect(validateForm(values({ amount: "abc" })).amount).toBe(
			"Enter a positive amount.",
		);
	});

	it("rejects an IBAN with an invalid checksum", () => {
		expect(
			validateForm(values({ paymentIban: "DE89370400440532013001" }))
				.paymentIban,
		).toBe("Enter a valid IBAN.");
	});

	it("does not require bank details for Vivid", () => {
		expect(
			validateForm(
				values({
					submissionType: "vivid_reimbursement",
					paymentIban: "",
					paymentBic: "",
				}),
			),
		).toEqual({});
	});
});

it("keeps a pending Vivid expense pending in member history", () => {
	expect(
		getStatusLabel(
			makeRequest({
				submission_type: "vivid_reimbursement",
				approval_status: "pending",
				payment_status: "not_required",
			}),
		),
	).toBe("Pending");
});

describe("resolveParsedReceiptCurrency", () => {
	it("selects EUR without a notice", () => {
		expect(resolveParsedReceiptCurrency({ currency: "EUR" })).toEqual({
			currency: "EUR",
			notice: null,
		});
	});

	it("leaves the currency alone when none was found", () => {
		expect(resolveParsedReceiptCurrency({ currency: null })).toEqual({
			currency: null,
			notice: null,
		});
	});

	it("selects a foreign currency and tells the member to enter the amount", () => {
		const result = resolveParsedReceiptCurrency({ currency: "USD" });
		expect(result.currency).toBe("USD");
		expect(result.notice).toMatch(/USD/);
		expect(result.notice).toMatch(/enter the amount yourself/);
	});

	it("warns about a currency the server could not name", () => {
		const result = resolveParsedReceiptCurrency({
			currency: null,
			currency_unrecognized: true,
		});
		expect(result.currency).toBeNull();
		expect(result.notice).toMatch(/currency is unclear/);
	});
});

describe("usesEcbSuggestion", () => {
	it("is true only for invoices", () => {
		expect(usesEcbSuggestion("invoice")).toBe(true);
		expect(usesEcbSuggestion("reimbursement")).toBe(false);
		expect(usesEcbSuggestion("vivid_reimbursement")).toBe(false);
	});
});

describe("getForeignCurrencyGuide", () => {
	it("tells a reimbursement to enter what the bank charged", () => {
		const guide = getForeignCurrencyGuide("reimbursement");
		expect(guide.eurLabel).toBe("Amount charged in EUR");
		expect(guide.help).toMatch(/bank actually charged/);
	});

	it("points a Vivid expense to the Vivid app", () => {
		expect(getForeignCurrencyGuide("vivid_reimbursement").help).toMatch(
			/Vivid app/,
		);
	});

	it("describes the ECB estimate for an invoice", () => {
		expect(getForeignCurrencyGuide("invoice").help).toMatch(/ECB/);
	});
});

describe("foreign-currency form helpers", () => {
	it("requires an euro payout for a foreign currency", () => {
		const errors = validateForm({
			...defaultValues,
			amount: "120",
			currency: "USD",
			amountEur: "",
			date: "2026-04-12",
			description: "US trip",
			department: "Community",
			paymentIban: "DE89370400440532013000",
			paymentBic: "COBADEFFXXX",
			receipt: {
				fileName: "r.pdf",
				mimeType: "application/pdf",
				sizeBytes: 1,
				storageBucket: "reimbursement-receipts",
				storagePath: "user/r.pdf",
			},
		});
		expect(errors.amountEur).toBe("Enter the amount in EUR.");
	});

	it("builds a foreign-currency payload with the euro payout", () => {
		expect(
			buildAmountPayload({
				...defaultValues,
				amount: "120",
				currency: "USD",
				amountEur: "112.4",
			}),
		).toEqual({
			amount: 112.4,
			receipt_amount: 120,
			receipt_currency: "USD",
		});
	});

	it("omits receipt fields for a euro request", () => {
		expect(
			buildAmountPayload({
				...defaultValues,
				amount: "42.5",
				currency: "EUR",
			}),
		).toEqual({ amount: 42.5 });
	});

	it("restores a foreign request into the edit form", () => {
		expect(
			buildEditValues(
				makeRequest({
					amount: 112.4,
					receipt_amount: 120,
					receipt_currency: "USD",
					fx_rate: 1.0856,
					fx_rate_date: "2026-04-11",
					approval_status: "not_approved",
					status: "rejected",
				}),
			),
		).toMatchObject({
			amount: "120",
			currency: "USD",
			amountEur: "112.4",
		});
	});

	it("formats the receipt amount beside the euro payout", () => {
		const formatted = formatReimbursementAmount({
			amount: 112.4,
			receipt_amount: 120,
			receipt_currency: "USD",
		});
		expect(formatted).toContain("112,40");
		expect(formatted).toContain("120,00");
		expect(formatted).toMatch(/\$|USD/);
	});

	it("notes when the ECB suggestion differs from the payout", () => {
		const note = formatFxSuggestionNote({
			amount: 100,
			receipt_amount: 120,
			receipt_currency: "USD",
			fx_rate: 1.0856,
			fx_rate_date: "2026-04-11",
		});
		expect(note).toMatch(/ECB suggested/);
		expect(note).toMatch(/1\.0856 USD/);
	});

	it("stays quiet when the payout matches the ECB suggestion", () => {
		expect(
			formatFxSuggestionNote({
				amount: 110.54,
				receipt_amount: 120,
				receipt_currency: "USD",
				fx_rate: 1.0856,
				fx_rate_date: "2026-04-11",
			}),
		).toBeNull();
	});
});
