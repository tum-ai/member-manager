import { maskIban } from "@member-manager/shared";
import { formatAmount } from "@/features/reimbursements/reimbursementSubmitUtils";
import type {
	ReimbursementApprovalStatus,
	ReimbursementPaymentStatus,
	ReimbursementRequest,
} from "./reimbursementTypes";

export const ALL_REIMBURSEMENT_REVIEW_FILTER = "all";
export type ReimbursementReviewApprovalFilter =
	| ReimbursementApprovalStatus
	| typeof ALL_REIMBURSEMENT_REVIEW_FILTER;
export type ReimbursementReviewPaymentFilter =
	| ReimbursementPaymentStatus
	| "closed"
	| typeof ALL_REIMBURSEMENT_REVIEW_FILTER;

/** Formats the euro payout alone (e.g. for the selectable review-queue figure). */
export function formatReviewAmount(value: number): string {
	return formatAmount(value);
}

export function formatReviewDate(value: string | undefined): string {
	if (!value) return "Not provided";
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return value;

	return new Intl.DateTimeFormat("en-GB", {
		day: "2-digit",
		month: "short",
		year: "numeric",
	}).format(date);
}

export function formatReviewStatus(value: string): string {
	return value
		.split("_")
		.map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
		.join(" ");
}

export function getReviewStage(request: ReimbursementRequest): string {
	if (request.approval_status === "not_approved") {
		return "Rejected";
	}
	if (request.status === "paid" || request.payment_status === "paid") {
		return "Paid";
	}
	if (
		request.payment_status === "not_required" &&
		request.approval_status === "approved"
	) {
		return "No payment required";
	}
	if (request.approval_status === "approved") {
		return "Ready for payment";
	}
	// Still `pending`: the first of the two approvals is in.
	if (request.first_approved_at) {
		return "First approved";
	}
	return "Needs approval";
}

/** Closed requests have finished review and do not need a payout action. */
export function isClosedReimbursement(request: ReimbursementRequest): boolean {
	return (
		request.approval_status === "not_approved" ||
		request.payment_status === "paid" ||
		(request.approval_status === "approved" &&
			request.payment_status === "not_required")
	);
}

/** Applies the same closed predicate used by the queue count and quick filter. */
export function matchesReimbursementPaymentFilter(
	request: ReimbursementRequest,
	filter: ReimbursementReviewPaymentFilter,
): boolean {
	if (filter === "closed") return isClosedReimbursement(request);
	return (
		filter === ALL_REIMBURSEMENT_REVIEW_FILTER ||
		request.payment_status === filter
	);
}

export function getRequesterName(request: ReimbursementRequest): string {
	return (
		request.requester_name ??
		request.person_name ??
		request.personName ??
		request.user_id
	);
}

export function getRequesterEmail(request: ReimbursementRequest): string {
	return request.requester_email ?? request.email ?? "Not provided";
}

export function getPaymentIban(request: ReimbursementRequest): string {
	if (request.submission_type === "vivid_reimbursement")
		return "Not applicable";
	return request.payment_iban ?? request.iban ?? "Not provided";
}

/**
 * Member-facing IBAN: country code, check digits, and last four characters
 * only. Reviewers need the full value for payouts; the requester only needs
 * to recognise which account they entered.
 */
export function getMaskedPaymentIban(request: ReimbursementRequest): string {
	if (request.submission_type === "vivid_reimbursement")
		return "Not applicable";
	return maskIban(request.payment_iban ?? request.iban ?? "") || "Not provided";
}

export function getPaymentBic(request: ReimbursementRequest): string {
	if (request.submission_type === "vivid_reimbursement")
		return "Not applicable";
	return request.payment_bic ?? request.bic ?? "Not provided";
}

export function getBankName(request: ReimbursementRequest): string {
	if (request.submission_type === "vivid_reimbursement")
		return "No payment required";
	return request.bank_name ?? request.payment_bank_name ?? "Not provided";
}

export function getReceiptLinks(request: ReimbursementRequest): {
	viewUrl: string | null;
	downloadUrl: string | null;
} {
	return {
		viewUrl:
			request.receipt_view_url ??
			request.receipt_url ??
			request.receiptUrl ??
			null,
		downloadUrl: request.receipt_download_url ?? null,
	};
}

export function hasReceiptEndpoint(request: ReimbursementRequest): boolean {
	const links = getReceiptLinks(request);
	return Boolean(links.viewUrl || links.downloadUrl);
}

export function matchesReimbursementReviewSearch(
	request: ReimbursementRequest,
	rawSearch: string,
): boolean {
	const search = rawSearch.trim().toLowerCase();
	if (!search) return true;

	return [
		getRequesterName(request),
		getRequesterEmail(request),
		...(request.submission_type === "vivid_reimbursement"
			? []
			: [
					getBankName(request),
					getPaymentIban(request),
					getPaymentBic(request),
				]),
		request.description,
		request.department,
		request.date,
		request.receipt_filename,
		String(request.amount),
		request.receipt_currency,
		request.receipt_amount !== null && request.receipt_amount !== undefined
			? String(request.receipt_amount)
			: null,
	].some((value) => value?.toLowerCase().includes(search));
}
