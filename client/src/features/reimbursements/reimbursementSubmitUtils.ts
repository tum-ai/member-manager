import {
	getReimbursementSubmissionTypeLabel,
	isValidIban,
} from "@member-manager/shared";
import type {
	ParsedReimbursementReceipt,
	ReimbursementRequest,
	ReimbursementSubmissionType,
} from "./reimbursementTypes";

export interface ReceiptState {
	fileName: string;
	mimeType: string;
	sizeBytes: number;
	storageBucket: string;
	storagePath: string;
	/**
	 * The receipt already attached to a request being edited. It isn't sent
	 * on resubmit, which tells the server to keep it.
	 */
	existing?: boolean;
}

export interface FormValues {
	submissionType: ReimbursementSubmissionType;
	/**
	 * Receipt amount in `currency`. For EUR this is also the payout; for a
	 * foreign currency the euro payout lives in `amountEur`.
	 */
	amount: string;
	/** ISO 4217 code; defaults to EUR. */
	currency: string;
	/** Euro payout when `currency` is not EUR; unused for euro requests. */
	amountEur: string;
	date: string;
	description: string;
	department: string;
	paymentIban: string;
	paymentBic: string;
	receipt: ReceiptState | null;
}

export type FormErrors = Partial<
	Record<keyof FormValues | "receiptFile", string>
>;

export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;
export const ALLOWED_RECEIPT_TYPES = new Set([
	"application/pdf",
	"image/jpeg",
	"image/jpg",
	"image/png",
]);

/** EUR first, then every other ISO code the runtime knows about. */
export function listReimbursementCurrencies(): string[] {
	const supported =
		typeof Intl !== "undefined" && "supportedValuesOf" in Intl
			? (
					Intl as unknown as { supportedValuesOf: (key: string) => string[] }
				).supportedValuesOf("currency")
			: ["EUR", "USD", "CHF", "GBP"];
	const rest = supported.filter((code) => code !== "EUR").sort();
	return ["EUR", ...rest];
}

export const defaultValues: FormValues = {
	submissionType: "reimbursement",
	amount: "",
	currency: "EUR",
	amountEur: "",
	date: "",
	description: "",
	department: "",
	paymentIban: "",
	paymentBic: "",
	receipt: null,
};

export function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : "Unknown error";
}

export function formatDate(value: string): string {
	return value
		? new Intl.DateTimeFormat("en-GB", {
				day: "2-digit",
				month: "short",
				year: "numeric",
			}).format(new Date(`${value}T00:00:00`))
		: "No date";
}

export function formatAmount(value: number): string {
	return new Intl.NumberFormat("de-DE", {
		style: "currency",
		currency: "EUR",
	}).format(Number(value));
}

export function formatCurrencyAmount(value: number, currency: string): string {
	try {
		return new Intl.NumberFormat("de-DE", {
			style: "currency",
			currency,
		}).format(Number(value));
	} catch {
		return `${Number(value).toFixed(2)} ${currency}`;
	}
}

/** Euro payout first, with the receipt amount beside it when present. */
export function formatReimbursementAmount(
	request: Pick<
		ReimbursementRequest,
		"amount" | "receipt_amount" | "receipt_currency"
	>,
): string {
	const eur = formatAmount(request.amount);
	if (
		request.receipt_currency &&
		request.receipt_amount !== null &&
		request.receipt_amount !== undefined
	) {
		return `${eur} (${formatCurrencyAmount(request.receipt_amount, request.receipt_currency)})`;
	}
	return eur;
}

/**
 * When the stored ECB suggestion differs from the euro payout, explain that
 * for reviewers. Returns null when there is nothing to note.
 */
export function formatFxSuggestionNote(
	request: Pick<
		ReimbursementRequest,
		| "amount"
		| "receipt_amount"
		| "receipt_currency"
		| "fx_rate"
		| "fx_rate_date"
	>,
): string | null {
	if (
		!request.fx_rate ||
		!request.receipt_amount ||
		!request.receipt_currency ||
		!request.fx_rate_date
	) {
		return null;
	}
	const suggested =
		Math.round((request.receipt_amount / request.fx_rate) * 100) / 100;
	if (Math.abs(suggested - request.amount) < 0.005) {
		return null;
	}
	return `ECB suggested ${formatAmount(suggested)} on ${formatDate(request.fx_rate_date)} (1 EUR = ${request.fx_rate} ${request.receipt_currency}).`;
}

export function getStatusLabel(
	request: Pick<
		ReimbursementRequest,
		"approval_status" | "payment_status" | "status" | "first_approved_at"
	>,
): string {
	if (request.approval_status === "not_approved") return "Not approved";
	if (
		request.payment_status === "not_required" &&
		request.approval_status === "approved"
	)
		return "No payment required";
	if (request.status === "paid" || request.payment_status === "paid")
		return "Paid";
	if (request.approval_status === "approved") return "Approved";
	if (request.first_approved_at) return "First approved";
	return "Pending";
}

export function getRequestTypeLabel(
	request: Pick<ReimbursementRequest, "submission_type">,
): string {
	return getReimbursementSubmissionTypeLabel(request.submission_type);
}

export function sortRequestsByDateDesc(
	requests: ReimbursementRequest[],
): ReimbursementRequest[] {
	return [...requests].sort((left, right) => {
		const rightTime = new Date(right.created_at ?? right.date ?? "").getTime();
		const leftTime = new Date(left.created_at ?? left.date ?? "").getTime();
		const safeRightTime = Number.isNaN(rightTime) ? 0 : rightTime;
		const safeLeftTime = Number.isNaN(leftTime) ? 0 : leftTime;

		return safeRightTime - safeLeftTime;
	});
}

export function readFileAsBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const result = String(reader.result ?? "");
			resolve(result.includes(",") ? result.split(",")[1] : result);
		};
		reader.onerror = () => reject(new Error("Could not read receipt file"));
		reader.readAsDataURL(file);
	});
}

/**
 * Only a rejected request can be edited and sent back to review. Mirrors the
 * server: a request that was already paid or booked in BuchhaltungsButler
 * before it was rejected (possible on older rows) stays closed.
 */
export function canResubmitRequest(request: ReimbursementRequest): boolean {
	return (
		request.approval_status === "not_approved" &&
		request.payment_status !== "paid" &&
		request.status !== "paid" &&
		request.bb_sync_status !== "synced" &&
		!request.bb_receipt_id_by_customer
	);
}

/** Form values for editing a rejected request, starting from what was submitted. */
export function buildEditValues(request: ReimbursementRequest): FormValues {
	const isVivid = request.submission_type === "vivid_reimbursement";
	const isForeign = Boolean(
		request.receipt_currency &&
			request.receipt_amount !== null &&
			request.receipt_amount !== undefined,
	);
	return {
		submissionType: request.submission_type,
		amount: isForeign ? String(request.receipt_amount) : String(request.amount),
		currency: isForeign ? (request.receipt_currency as string) : "EUR",
		amountEur: isForeign ? String(request.amount) : "",
		date: request.date,
		description: request.description,
		department: request.department,
		paymentIban: isVivid ? "" : (request.payment_iban ?? request.iban ?? ""),
		paymentBic: isVivid ? "" : (request.payment_bic ?? request.bic ?? ""),
		receipt: request.receipt_filename
			? {
					fileName: request.receipt_filename,
					mimeType: request.receipt_mime_type ?? "",
					sizeBytes: 0,
					storageBucket: "",
					storagePath: "",
					existing: true,
				}
			: null,
	};
}

export function validateForm(values: FormValues): FormErrors {
	const errors: FormErrors = {};
	const amount = Number(values.amount);
	const isForeign = values.currency !== "EUR";

	if (!values.amount || Number.isNaN(amount) || amount <= 0)
		errors.amount = "Enter a positive amount.";
	if (isForeign) {
		const amountEur = Number(values.amountEur);
		if (!values.amountEur || Number.isNaN(amountEur) || amountEur <= 0) {
			errors.amountEur = "Enter the amount in EUR.";
		}
	}
	if (!values.date) errors.date = "Select the expense date.";
	if (!values.description.trim())
		errors.description = "Describe what this request is for.";
	if (!values.department) errors.department = "Select a department.";
	if (!values.receipt) errors.receiptFile = "Attach a receipt.";
	if (values.submissionType !== "vivid_reimbursement") {
		if (!values.paymentIban.trim()) {
			errors.paymentIban = "IBAN is required.";
		} else if (!isValidIban(values.paymentIban)) {
			errors.paymentIban = "Enter a valid IBAN.";
		}
		if (!values.paymentBic.trim()) errors.paymentBic = "BIC is required.";
	}

	return errors;
}

/** Payload fields derived from the amount / currency form values. */
export function buildAmountPayload(values: FormValues): {
	amount: number;
	receipt_amount?: number;
	receipt_currency?: string;
} {
	if (values.currency === "EUR") {
		return { amount: Number(values.amount) };
	}
	return {
		amount: Number(values.amountEur),
		receipt_amount: Number(values.amount),
		receipt_currency: values.currency,
	};
}

export interface ParsedReceiptCurrency {
	/** Currency to select; null leaves the current selection. */
	currency: string | null;
	/** Warning toast for the member, or null when the normal success toast fits. */
	notice: string | null;
}

/**
 * Decides which currency a parsed receipt selects. The amount is deliberately
 * never prefilled: a misread total went unchecked into too many requests, so
 * the member always types it. A receipt that names a foreign currency selects
 * it, so the euro field and its guidance show up right away.
 */
export function resolveParsedReceiptCurrency(
	parsed: Pick<ParsedReimbursementReceipt, "currency"> &
		Partial<Pick<ParsedReimbursementReceipt, "currency_unrecognized">>,
): ParsedReceiptCurrency {
	if (parsed.currency_unrecognized) {
		return {
			currency: null,
			notice:
				"Receipt details extracted, but the receipt's currency is unclear. Check the currency and enter the amount yourself.",
		};
	}
	if (!parsed.currency) {
		return { currency: null, notice: null };
	}
	if (parsed.currency === "EUR") {
		return { currency: "EUR", notice: null };
	}
	return {
		currency: parsed.currency,
		notice: `Receipt details extracted. The receipt is in ${parsed.currency}; enter the amount yourself.`,
	};
}

/** Only invoices are paid from the receipt, so only they get an ECB estimate. */
export function usesEcbSuggestion(
	submissionType: ReimbursementSubmissionType,
): boolean {
	return submissionType === "invoice";
}

export interface ForeignCurrencyGuide {
	/** Label of the euro amount field. */
	eurLabel: string;
	/** What the member has to enter, and what to attach. */
	help: string;
}

/**
 * Per-type wording for the euro amount of a foreign-currency request. A
 * reimbursement and a Vivid expense are settled at the member's own cost, so
 * they enter what was really charged; an invoice is paid by TUM.ai later, so
 * an ECB estimate (shown separately) is the starting point.
 */
export function getForeignCurrencyGuide(
	submissionType: ReimbursementSubmissionType,
): ForeignCurrencyGuide {
	switch (submissionType) {
		case "invoice":
			return {
				eurLabel: "Amount in EUR",
				help: "Estimated with the ECB rate. Change it if the invoice states another euro amount.",
			};
		case "vivid_reimbursement":
			return {
				eurLabel: "Amount charged in EUR",
				help: "Enter the euro amount the Vivid app shows for this payment.",
			};
		default:
			return {
				eurLabel: "Amount charged in EUR",
				help: "Enter the euro amount your bank actually charged. You are reimbursed exactly this amount.",
			};
	}
}
