import { z } from "zod";
import { isActiveMember } from "./permissions.js";

/** Submission variants supported by the reimbursement workflow. */
export const REIMBURSEMENT_SUBMISSION_TYPES = [
	"reimbursement",
	"invoice",
	"vivid_reimbursement",
] as const;

export type ReimbursementSubmissionType =
	(typeof REIMBURSEMENT_SUBMISSION_TYPES)[number];

/** Canonical parser for API payloads containing a reimbursement variant. */
export const reimbursementSubmissionTypeSchema = z.enum(
	REIMBURSEMENT_SUBMISSION_TYPES,
);

/** Lifecycle states used by the reimbursement record. */
export const REIMBURSEMENT_STATUSES = [
	"requested",
	"rejected",
	"paid",
] as const;
export type ReimbursementStatus = (typeof REIMBURSEMENT_STATUSES)[number];

export const REIMBURSEMENT_APPROVAL_STATUSES = [
	"pending",
	"approved",
	"not_approved",
] as const;
export type ReimbursementApprovalStatus =
	(typeof REIMBURSEMENT_APPROVAL_STATUSES)[number];

/** Payment state; Vivid expenses use `not_required` because they are never paid through this tool. */
export const REIMBURSEMENT_PAYMENT_STATUSES = [
	"to_be_paid",
	"paid",
	"not_required",
] as const;
export type ReimbursementPaymentStatus =
	(typeof REIMBURSEMENT_PAYMENT_STATUSES)[number];

export const REIMBURSEMENT_REVIEW_ACTIONS = [
	"approve",
	"reject",
	"mark_paid",
] as const;
export type ReimbursementReviewAction =
	(typeof REIMBURSEMENT_REVIEW_ACTIONS)[number];

export type ReimbursementBuchhaltungsButlerSyncStatus =
	| "not_synced"
	| "pending"
	| "synced"
	| "failed";

export const VIVID_REIMBURSEMENT_SUBMISSION_TYPE =
	"vivid_reimbursement" as const;

/** Member roles allowed to submit Vivid expenses when the member is active. */
export const VIVID_REIMBURSEMENT_ELIGIBLE_MEMBER_ROLES = [
	"Team Lead",
	"President",
	"Vice-President",
] as const;

export interface VividReimbursementEligibilityMember {
	member_role?: string | null;
	member_status?: string | null;
	active?: boolean | null;
}

/**
 * Resolves the role portion of Vivid eligibility without depending on a
 * framework or database. Admin status is checked by the server separately.
 */
export function isVividReimbursementEligibleMember(
	member: VividReimbursementEligibilityMember | null | undefined,
): boolean {
	return (
		isActiveMember(member) &&
		VIVID_REIMBURSEMENT_ELIGIBLE_MEMBER_ROLES.includes(
			member?.member_role as (typeof VIVID_REIMBURSEMENT_ELIGIBLE_MEMBER_ROLES)[number],
		)
	);
}

/** Vivid expenses are tracked as expenses but never enter payout totals. */
export function reimbursementRequiresPayout(
	submissionType: string | null | undefined,
): boolean {
	return submissionType !== VIVID_REIMBURSEMENT_SUBMISSION_TYPE;
}

/** Human-readable labels used consistently in UI and Slack notifications. */
export function getReimbursementSubmissionTypeLabel(
	submissionType: string | null | undefined,
): string {
	switch (submissionType) {
		case "invoice":
			return "Invoice";
		case VIVID_REIMBURSEMENT_SUBMISSION_TYPE:
			return "Vivid Reimbursement";
		default:
			return "Reimbursement";
	}
}

export interface ReimbursementRequest {
	id: string;
	user_id: string;
	requester_name?: string | null;
	requester_email?: string | null;
	person_name?: string | null;
	personName?: string | null;
	email?: string | null;
	/** Euro payout (or tracked euro amount for Vivid). Always EUR. */
	amount: number;
	/**
	 * Amount printed on the receipt in `receipt_currency`. Null for euro
	 * requests and for rows created before foreign-currency support.
	 */
	receipt_amount?: number | null;
	/**
	 * ISO 4217 code of `receipt_amount`. Never `EUR` (euro requests leave this
	 * null). Null for rows created before foreign-currency support.
	 */
	receipt_currency?: string | null;
	/**
	 * ECB units of `receipt_currency` per 1 EUR used to suggest the euro
	 * payout. Null when the lookup failed or the request is in euros.
	 */
	fx_rate?: number | null;
	/** Publication date of `fx_rate`; may precede the expense date. */
	fx_rate_date?: string | null;
	date: string;
	description: string;
	department: string;
	submission_type: ReimbursementSubmissionType;
	payment_iban?: string | null;
	payment_bic?: string | null;
	iban?: string | null;
	bic?: string | null;
	bank_name?: string | null;
	payment_bank_name?: string | null;
	receipt_filename?: string | null;
	receipt_mime_type?: string | null;
	receipt_url?: string | null;
	receiptUrl?: string | null;
	/**
	 * Authenticated API path that serves the receipt inline, scoped to the list
	 * that returned the row: `/api/reimbursements/:id/receipt` for the owner's
	 * own requests, `/api/reimbursements/review/:id/receipt` for reviewers.
	 * `null` when no receipt payload is stored.
	 */
	receipt_view_url?: string | null;
	/** Same endpoint as `receipt_view_url` with `?download=1` (attachment). */
	receipt_download_url?: string | null;
	/** Whether a receipt file (inline or in storage) is stored for the row. */
	receipt_has_payload?: boolean;
	status: ReimbursementStatus;
	approval_status: ReimbursementApprovalStatus;
	/**
	 * Set by the first of the two "Approve" clicks. The request stays
	 * `pending` until the second one makes it `approved`.
	 */
	first_approved_at?: string | null;
	first_approved_by?: string | null;
	payment_status: ReimbursementPaymentStatus;
	rejection_reason?: string | null;
	/** How often the requester fixed and resubmitted this request after a rejection. */
	resubmission_count?: number | null;
	resubmitted_at?: string | null;
	/** The rejection reason the requester addressed with their last resubmission. */
	last_rejection_reason?: string | null;
	bb_sync_status?: ReimbursementBuchhaltungsButlerSyncStatus | null;
	bb_receipt_id_by_customer?: string | null;
	bb_receipt_filename?: string | null;
	bb_synced_at?: string | null;
	bb_sync_error?: string | null;
	bb_sync_attempts?: number | null;
	bb_last_sync_attempt_at?: string | null;
	bb_synced_by?: string | null;
	finance_project_id?: string | null;
	finance_plan_item_id?: string | null;
	bb_posting_external_id?: string | null;
	created_at?: string;
	updated_at?: string;
}

/**
 * A request as the other members of its department see it: enough to notice
 * that an invoice was already submitted, and nothing more. It deliberately has
 * no receipt, payment details or rejection reason.
 */
export interface DepartmentReimbursementRequest {
	id: string;
	requester_name: string | null;
	/** Whether the caller submitted this request. */
	is_own: boolean;
	amount: number;
	receipt_amount?: number | null;
	receipt_currency?: string | null;
	date: string;
	description: string;
	submission_type: ReimbursementSubmissionType;
	status: ReimbursementStatus;
	approval_status: ReimbursementApprovalStatus;
	first_approved_at: string | null;
	payment_status: ReimbursementPaymentStatus;
	created_at: string;
}

/** Response of `GET /reimbursements/department`. */
export interface DepartmentReimbursementsResponse {
	/** The caller's department; `null` (and no requests) without one. */
	department: string | null;
	/** One page of the department's requests, newest first. */
	requests: DepartmentReimbursementRequest[];
	/** Number of requests across all pages. */
	total: number;
	/** The page returned, starting at 1. A page past the end returns the last one. */
	page: number;
	page_size: number;
}

export interface BuchhaltungsButlerSyncStatus {
	sync_enabled: boolean;
	configured: boolean;
	available: boolean;
	unavailable_reason?: "disabled" | "missing_credentials" | null;
}

export interface ReimbursementReviewResponse {
	requests: ReimbursementRequest[];
	receipt_endpoints?: {
		bulk_download_url?: string | null;
	} | null;
	integrations?: {
		buchhaltungsbutler?: BuchhaltungsButlerSyncStatus | null;
	} | null;
}

export interface ReimbursementReviewIntegrationsResponse {
	buchhaltungsbutler?: BuchhaltungsButlerSyncStatus | null;
}

export interface CreateReimbursementRequestPayload {
	/** Euro payout the member wants paid / tracked. Always EUR. */
	amount: number;
	date: string;
	description: string;
	department: string;
	submission_type: ReimbursementSubmissionType;
	payment_iban?: string | null;
	payment_bic?: string | null;
	/**
	 * Amount printed on the receipt. Required together with `receipt_currency`
	 * when the receipt is not in euros; omitted for euro requests.
	 */
	receipt_amount?: number | null;
	/**
	 * ISO 4217 code of `receipt_amount`. Never send `EUR`; omit both fields
	 * for a euro request. The server re-resolves the ECB rate itself.
	 */
	receipt_currency?: string | null;
	receipt_filename: string;
	receipt_mime_type: string;
	receipt_base64?: string | null;
	receipt_storage_bucket?: string | null;
	receipt_storage_path?: string | null;
	receipt_size_bytes?: number | null;
}

/** Response of `GET /reimbursements/exchange-rate`. */
export interface ReimbursementExchangeRateResponse {
	currency: string;
	/** True when an ECB quote was found for the lookback window. */
	available: boolean;
	/** Units of `currency` per 1 EUR; null when unavailable. */
	rate: number | null;
	/** Publication date of `rate`; null when unavailable. */
	rate_date: string | null;
	/**
	 * `amount / rate` rounded to cents when both `amount` and `rate` are set;
	 * otherwise null.
	 */
	suggested_eur: number | null;
}

/**
 * Body of `POST /reimbursements/:requestId/resubmit`: the corrected request.
 * Leaving out the receipt keeps the one already attached to the request.
 */
export type ResubmitReimbursementRequestPayload = Omit<
	CreateReimbursementRequestPayload,
	"receipt_filename" | "receipt_mime_type"
> & {
	receipt_filename?: string | null;
	receipt_mime_type?: string | null;
};

export interface ParseReimbursementReceiptPayload {
	receipt_filename: string;
	receipt_mime_type: string;
	receipt_base64?: string | null;
	receipt_storage_bucket?: string | null;
	receipt_storage_path?: string | null;
}

export interface CreateReceiptUploadUrlPayload {
	receipt_filename: string;
	receipt_mime_type: string;
	receipt_size_bytes: number;
}

export interface ReceiptUploadResult {
	bucket: string;
	path: string;
	token: string;
	signed_url: string;
}

export interface ParsedReimbursementReceipt {
	amount: number | null;
	/**
	 * ISO 4217 code printed on the receipt, or null when none was found.
	 * `amount` is in this currency, not necessarily EUR.
	 */
	currency: string | null;
	/**
	 * True when the receipt names a currency that is not an ISO 4217 code (say
	 * "US$"). `currency` and `amount` are then null, and the client warns
	 * instead of treating the receipt as one without a currency.
	 */
	currency_unrecognized: boolean;
	date: string | null;
	description: string | null;
	payment_iban: string | null;
	payment_bic: string | null;
}

export interface ReviewReimbursementRequestPayload {
	requestId: string;
	action: ReimbursementReviewAction;
	rejection_reason?: string;
	/**
	 * `resubmission_count` of the version the reviewer is looking at. The
	 * server refuses an approve or reject if the request was resubmitted since.
	 */
	expected_revision?: number;
}

export interface UpdateReimbursementDepartmentPayload {
	requestId: string;
	department: string;
}

export interface UpdateReimbursementFinanceLinksPayload {
	requestId: string;
	finance_project_id: string | null;
	finance_plan_item_id: string | null;
	bb_posting_external_id: string | null;
}

export interface SyncBuchhaltungsButlerPayload {
	requestId: string;
	force?: boolean;
}
