import {
	isVividReimbursementEligibleMember,
	normalizeIban,
} from "@member-manager/shared";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useToast } from "@/contexts/ToastContext";
import {
	ALLOWED_RECEIPT_TYPES,
	buildAmountPayload,
	buildEditValues,
	canResubmitRequest,
	defaultValues,
	type FormErrors,
	type FormValues,
	getErrorMessage,
	MAX_RECEIPT_BYTES,
	resolveParsedReceiptCurrency,
	sortRequestsByDateDesc,
	usesEcbSuggestion,
	validateForm,
} from "@/features/reimbursements/reimbursementSubmitUtils";
import type {
	CreateReimbursementRequestPayload,
	ReimbursementExchangeRateResponse,
	ReimbursementRequest,
	ReimbursementSubmissionType,
} from "@/features/reimbursements/reimbursementTypes";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { useMemberData } from "@/hooks/useMemberData";
import { useReimbursementRequests } from "@/hooks/useReimbursementRequests";
import { useSepaData } from "@/hooks/useSepaData";
import { apiClient } from "@/lib/apiClient";

export function useReimbursementForm(userId: string) {
	const { showToast } = useToast();
	const {
		requests,
		isLoading,
		error,
		createRequestAsync,
		isCreating,
		resubmitRequestAsync,
		isResubmitting,
		uploadReceiptAsync,
		isUploadingReceipt,
		parseReceiptAsync,
		isParsingReceipt,
	} = useReimbursementRequests(userId);
	const { member, isLoading: isMemberLoading } = useMemberData(userId);
	const { isAdmin, isLoading: isAdminLoading } = useIsAdmin(userId);
	const { sepa, isLoading: isSepaLoading } = useSepaData(userId);
	const [values, setValues] = useState<FormValues>(defaultValues);
	const [errors, setErrors] = useState<FormErrors>({});
	// The rejected request whose corrections the form currently holds; null
	// while the form is for a new request.
	const [editingRequest, setEditingRequest] =
		useState<ReimbursementRequest | null>(null);
	// Bumped whenever the form switches to another request or resets, so
	// receipt work started for the previous form can tell it is stale.
	const formSession = useRef(0);
	// Once the member edits the euro amount, later rate lookups only refresh
	// the hint — they must not overwrite the number they typed.
	const amountEurIsManual = useRef(false);
	const [fxHint, setFxHint] = useState<string | null>(null);
	const [isFetchingFx, setIsFetchingFx] = useState(false);
	const [isReadingReceipt, setIsReadingReceipt] = useState(false);
	const [isDraggingReceipt, setIsDraggingReceipt] = useState(false);
	const memberDepartment =
		typeof (member as { department?: unknown } | undefined)?.department ===
		"string"
			? ((member as { department: string }).department ?? "")
			: "";
	const profileIban = typeof sepa?.iban === "string" ? sepa.iban : "";
	const profileBic = typeof sepa?.bic === "string" ? sepa.bic : "";
	const canSubmitVivid =
		!isAdminLoading &&
		(isAdmin ||
			(!isMemberLoading &&
				isVividReimbursementEligibleMember(
					member as {
						active?: boolean | null;
						member_status?: string | null;
						member_role?: string | null;
					},
				)));
	// Reimbursement and invoice submissions share one paymentIban/paymentBic
	// field, but must not leak into each other when the member switches
	// submission type mid-form. These drafts remember what was last shown for
	// each type so switching back restores it instead of the other type's
	// value. `null` means "not visited yet" (fall back to the profile
	// IBAN/BIC for reimbursement); an empty string is a deliberate clear and
	// must be kept as-is. A parsed receipt may also seed `invoiceDraft` while
	// another type is shown (see `applyParsedPayeeDetails`).
	const reimbursementDraft = useRef<{
		iban: string | null;
		bic: string | null;
	}>({ iban: null, bic: null });
	const invoiceDraft = useRef<{ iban: string | null; bic: string | null }>({
		iban: null,
		bic: null,
	});
	// The submission type as of the latest commit. Receipt parsing resolves
	// asynchronously, after the member may have switched type, so it must not
	// rely on the `values` its closure captured at upload time.
	const latestSubmissionType = useRef(values.submissionType);
	useEffect(() => {
		latestSubmissionType.current = values.submissionType;
	}, [values.submissionType]);
	// Likewise for the currency a receipt parse is about to replace.
	const latestCurrency = useRef(values.currency);
	useEffect(() => {
		latestCurrency.current = values.currency;
	}, [values.currency]);

	useEffect(() => {
		if (!memberDepartment && !profileIban && !profileBic) {
			return;
		}

		setValues((current) => ({
			...current,
			department: current.department || memberDepartment,
			paymentIban:
				current.submissionType === "reimbursement"
					? current.paymentIban || profileIban
					: current.paymentIban,
			paymentBic:
				current.submissionType === "reimbursement"
					? current.paymentBic || profileBic
					: current.paymentBic,
		}));
	}, [memberDepartment, profileIban, profileBic]);

	const isReceiptBusy =
		isReadingReceipt || isUploadingReceipt || isParsingReceipt;

	const setField = <Key extends keyof FormValues>(
		field: Key,
		value: FormValues[Key],
	): void => {
		if (field === "amountEur") amountEurIsManual.current = true;
		if (field === "currency") {
			amountEurIsManual.current = false;
			if (value === "EUR") {
				setFxHint(null);
			}
		}
		setValues((current) => {
			const next = { ...current, [field]: value };
			if (field === "currency" && value === "EUR") {
				next.amountEur = "";
			}
			return next;
		});
		setErrors((current) => ({ ...current, [field]: undefined }));
	};

	// Suggest a euro amount from the ECB rate whenever the foreign amount or
	// date changes. Only invoices get one: a reimbursement or Vivid expense
	// must be entered as actually charged. A member-edited euro amount is
	// never overwritten.
	useEffect(() => {
		if (
			values.currency === "EUR" ||
			!usesEcbSuggestion(values.submissionType)
		) {
			setFxHint(null);
			setIsFetchingFx(false);
			return;
		}

		const receiptAmount = Number(values.amount);
		if (
			!values.date ||
			!values.amount ||
			Number.isNaN(receiptAmount) ||
			receiptAmount <= 0
		) {
			setFxHint(
				"Enter the receipt amount and date to look up an ECB euro suggestion, or type the amount from your bank statement.",
			);
			setIsFetchingFx(false);
			return;
		}

		const session = formSession.current;
		const controller = new AbortController();
		setIsFetchingFx(true);

		const params = new URLSearchParams({
			currency: values.currency,
			date: values.date,
			amount: String(receiptAmount),
		});

		void (async () => {
			try {
				const result = await apiClient<ReimbursementExchangeRateResponse>(
					`/api/reimbursements/exchange-rate?${params.toString()}`,
					{ signal: controller.signal },
				);
				if (session !== formSession.current) return;

				if (!result.available || result.rate === null || !result.rate_date) {
					setFxHint(
						"No ECB rate found for this currency and date. Enter the amount in EUR as charged on your bank statement.",
					);
					return;
				}

				const suggested =
					result.suggested_eur !== null ? String(result.suggested_eur) : null;
				setFxHint(
					`ECB rate on ${result.rate_date}: 1 EUR = ${result.rate} ${result.currency}. Use your bank-statement euros if they differ.`,
				);
				if (!amountEurIsManual.current && suggested !== null) {
					setValues((current) => ({ ...current, amountEur: suggested }));
					setErrors((current) => ({ ...current, amountEur: undefined }));
				}
			} catch (error) {
				if (controller.signal.aborted) return;
				if (session !== formSession.current) return;
				setFxHint(
					`Could not look up an ECB rate (${getErrorMessage(error)}). Enter the amount in EUR as charged on your bank statement.`,
				);
			} finally {
				if (session === formSession.current) {
					setIsFetchingFx(false);
				}
			}
		})();

		return () => controller.abort();
	}, [values.currency, values.submissionType, values.amount, values.date]);

	const handleSubmissionTypeChange = (
		nextType: ReimbursementSubmissionType | "",
	): void => {
		if (!nextType || (nextType === "vivid_reimbursement" && !canSubmitVivid)) {
			return;
		}

		// Stash whatever is currently shown under the type being left (read from
		// the latest render's state, not from inside the setValues updater,
		// which must stay a pure function of its input), then restore the
		// target type's own draft. While the SEPA profile is still loading, a
		// blank reimbursement field doesn't yet mean "deliberately cleared" —
		// it's just the unset default — so keep it as "unvisited" (null) rather
		// than locking in a blank that would block the profile IBAN once it
		// arrives.
		if (values.submissionType === "reimbursement") {
			reimbursementDraft.current = {
				iban: values.paymentIban || (isSepaLoading ? null : ""),
				bic: values.paymentBic || (isSepaLoading ? null : ""),
			};
		} else if (values.submissionType === "invoice") {
			invoiceDraft.current = {
				iban: values.paymentIban,
				bic: values.paymentBic,
			};
		}
		const nextDraft =
			nextType === "reimbursement"
				? reimbursementDraft.current
				: invoiceDraft.current;

		// An ECB estimate only fits an invoice; leaving it behind would prefill
		// what a reimbursement must take from the bank statement.
		const keepAmountEur =
			amountEurIsManual.current || usesEcbSuggestion(nextType);
		setValues((current) => ({
			...current,
			submissionType: nextType,
			amountEur: keepAmountEur ? current.amountEur : "",
			paymentIban:
				nextType === "vivid_reimbursement"
					? ""
					: (nextDraft.iban ??
						(nextType === "reimbursement" ? profileIban : "")),
			paymentBic:
				nextType === "vivid_reimbursement"
					? ""
					: (nextDraft.bic ?? (nextType === "reimbursement" ? profileBic : "")),
		}));
		setErrors((current) => ({
			...current,
			submissionType: undefined,
			paymentIban: undefined,
			paymentBic: undefined,
		}));
	};

	// Bank details printed on a receipt belong to whoever issued it, i.e. the
	// payee of an invoice. They go to the invoice slot only: straight into the
	// fields if Invoice is selected now, otherwise into the stashed invoice
	// draft that selecting Invoice restores. They must never replace the
	// member's own payout IBAN on a reimbursement. Returns the bank-detail
	// patch to merge into the visible form values.
	const applyParsedPayeeDetails = (
		parsedIban: string | null,
		parsedBic: string | null,
	): Partial<Pick<FormValues, "paymentIban" | "paymentBic">> => {
		const patch: Partial<Pick<FormValues, "paymentIban" | "paymentBic">> = {};
		if (latestSubmissionType.current === "invoice") {
			if (parsedIban) patch.paymentIban = parsedIban;
			if (parsedBic) patch.paymentBic = parsedBic;
			return patch;
		}
		invoiceDraft.current = {
			iban: parsedIban ?? invoiceDraft.current.iban,
			bic: parsedBic ?? invoiceDraft.current.bic,
		};
		return patch;
	};

	const processReceiptFile = async (file: File): Promise<void> => {
		if (!ALLOWED_RECEIPT_TYPES.has(file.type)) {
			setErrors((current) => ({
				...current,
				receiptFile: "Upload a PDF, JPG, or PNG receipt.",
			}));
			return;
		}

		if (file.size > MAX_RECEIPT_BYTES) {
			setErrors((current) => ({
				...current,
				receiptFile: "Receipt must be 10 MB or smaller.",
			}));
			return;
		}

		setIsReadingReceipt(true);
		// Upload and parsing resolve later. If the member meanwhile started
		// editing another request (or reset the form), the results belong to a
		// form that is gone and must not land in this one.
		const session = formSession.current;
		const isStale = () => session !== formSession.current;
		try {
			const uploadedReceipt = await uploadReceiptAsync({ file });
			if (isStale()) return;
			const nextReceipt = {
				fileName: uploadedReceipt.fileName,
				mimeType: uploadedReceipt.mimeType,
				sizeBytes: uploadedReceipt.sizeBytes,
				storageBucket: uploadedReceipt.storageBucket,
				storagePath: uploadedReceipt.storagePath,
			};
			setField("receipt", nextReceipt);
			setErrors((current) => ({ ...current, receiptFile: undefined }));

			try {
				const parsedReceipt = await parseReceiptAsync({
					receipt_filename: nextReceipt.fileName,
					receipt_mime_type: nextReceipt.mimeType,
					receipt_storage_bucket: nextReceipt.storageBucket,
					receipt_storage_path: nextReceipt.storagePath,
				});
				if (isStale()) return;

				// Resolve the payee patch (and any draft write) outside the updater,
				// which must stay a pure function of its input.
				const payeeDetails = applyParsedPayeeDetails(
					parsedReceipt.payment_iban || null,
					parsedReceipt.payment_bic || null,
				);
				// The amount is never prefilled, only the currency.
				const parsedCurrency = resolveParsedReceiptCurrency(parsedReceipt);
				// A changed currency invalidates the euro amount entered for the old one.
				const currencyChanged =
					parsedCurrency.currency !== null &&
					parsedCurrency.currency !== latestCurrency.current;
				if (currencyChanged) amountEurIsManual.current = false;
				setValues((current) => {
					return {
						...current,
						currency: parsedCurrency.currency ?? current.currency,
						amountEur: currencyChanged ? "" : current.amountEur,
						date: parsedReceipt.date ?? current.date,
						description: parsedReceipt.description ?? current.description,
						...payeeDetails,
					};
				});
				if (parsedCurrency.notice) {
					showToast(parsedCurrency.notice, "warning");
				} else {
					showToast(
						"Receipt details extracted. Please review them and enter the amount.",
						"success",
					);
				}
			} catch (parseError) {
				if (isStale()) return;
				showToast(
					`Receipt attached, but automatic extraction failed: ${getErrorMessage(
						parseError,
					)} Fill the fields manually.`,
					"warning",
				);
			}
		} catch (readError) {
			if (isStale()) return;
			setErrors((current) => ({
				...current,
				receiptFile: `Could not upload receipt: ${getErrorMessage(readError)}`,
			}));
		} finally {
			setIsReadingReceipt(false);
		}
	};

	const handleReceiptChange = (
		event: React.ChangeEvent<HTMLInputElement>,
	): void => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (file) void processReceiptFile(file);
	};

	const handleReceiptDrop = (
		event: React.DragEvent<HTMLLabelElement>,
	): void => {
		event.preventDefault();
		setIsDraggingReceipt(false);
		if (isReceiptBusy) return;
		const file = event.dataTransfer.files?.[0];
		if (file) void processReceiptFile(file);
	};

	const handleSubmit = async (
		event: React.FormEvent<HTMLFormElement>,
	): Promise<void> => {
		event.preventDefault();

		const nextErrors = validateForm(values);
		setErrors(nextErrors);
		if (Object.keys(nextErrors).length > 0) {
			return;
		}
		if (values.submissionType === "vivid_reimbursement" && !canSubmitVivid) {
			showToast(
				"Vivid Reimbursement is only available to eligible active leaders or admins.",
				"error",
			);
			return;
		}

		const details = {
			...buildAmountPayload(values),
			date: values.date,
			description: values.description.trim(),
			department: values.department,
			submission_type: values.submissionType,
			...(values.submissionType === "vivid_reimbursement"
				? {}
				: {
						payment_iban: normalizeIban(values.paymentIban),
						payment_bic: values.paymentBic.trim(),
					}),
		};
		const receiptFields = {
			receipt_filename: values.receipt?.fileName ?? "",
			receipt_mime_type: values.receipt?.mimeType ?? "",
			receipt_storage_bucket: values.receipt?.storageBucket ?? "",
			receipt_storage_path: values.receipt?.storagePath ?? "",
			receipt_size_bytes: values.receipt?.sizeBytes ?? null,
		};

		if (editingRequest) {
			try {
				// Leaving the receipt out keeps the one already on the request.
				await resubmitRequestAsync({
					requestId: editingRequest.id,
					payload: values.receipt?.existing
						? details
						: { ...details, ...receiptFields },
				});
				showToast("Request resubmitted for review.", "success");
				resetForm();
			} catch (submitError) {
				// The server keeps the new upload when a resubmit fails, so the
				// form keeps it too and a retry sends the same receipt.
				showToast(
					`Error resubmitting request: ${getErrorMessage(submitError)}`,
					"error",
				);
			}
			return;
		}

		const payload: CreateReimbursementRequestPayload = {
			...details,
			...receiptFields,
		};

		try {
			await createRequestAsync(payload);
			showToast("Reimbursement request submitted.", "success");
			resetForm();
		} catch (submitError) {
			showToast(
				`Error submitting reimbursement request: ${getErrorMessage(submitError)}`,
				"error",
			);
		}
	};

	/** Back to a blank new-request form, prefilled from the member's profile. */
	const resetForm = (): void => {
		reimbursementDraft.current = { iban: null, bic: null };
		invoiceDraft.current = { iban: null, bic: null };
		amountEurIsManual.current = false;
		formSession.current += 1;
		setEditingRequest(null);
		setFxHint(null);
		setValues({
			...defaultValues,
			department: memberDepartment,
			paymentIban: profileIban,
			paymentBic: profileBic,
		});
		setErrors({});
	};

	const startEditing = (request: ReimbursementRequest): void => {
		if (!canResubmitRequest(request)) return;
		const nextValues = buildEditValues(request);
		// Seed the type's own bank-detail draft with what the request used, so
		// switching type and back restores it instead of the profile IBAN.
		const submittedAccount = {
			iban: nextValues.paymentIban,
			bic: nextValues.paymentBic,
		};
		reimbursementDraft.current =
			nextValues.submissionType === "reimbursement"
				? submittedAccount
				: { iban: null, bic: null };
		invoiceDraft.current =
			nextValues.submissionType === "invoice"
				? submittedAccount
				: { iban: null, bic: null };
		// Keep the stored euro payout when editing; don't let a rate refetch
		// replace what was already submitted.
		amountEurIsManual.current = nextValues.currency !== "EUR";
		formSession.current += 1;
		setEditingRequest(request);
		setFxHint(null);
		setValues(nextValues);
		setErrors({});
	};

	const isSubmitDisabled = isCreating || isResubmitting || isReceiptBusy;
	const showDepartmentWarning =
		Boolean(memberDepartment) &&
		Boolean(values.department) &&
		values.department !== memberDepartment;
	const sortedRequests = sortRequestsByDateDesc(requests);

	return {
		values,
		errors,
		isLoading,
		error,
		isCreating,
		isResubmitting,
		editingRequest,
		startEditing,
		cancelEditing: resetForm,
		isReceiptBusy,
		isDraggingReceipt,
		setIsDraggingReceipt,
		isSubmitDisabled,
		canSubmitVivid,
		showDepartmentWarning,
		sortedRequests,
		fxHint,
		isFetchingFx,
		setField,
		handleSubmissionTypeChange,
		handleReceiptChange,
		handleReceiptDrop,
		handleSubmit,
	};
}
