import { act, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateReimbursementRequestPayload } from "@/features/reimbursements/reimbursementTypes";
import { HttpResponse, http, server } from "@/test/mswServer";
import { renderHookWithClient } from "@/test/renderWithClient";
import { useReimbursementForm } from "./useReimbursementForm";

const { showToast, memberState, sepaState } = vi.hoisted(() => ({
	showToast: vi.fn(),
	memberState: {
		member: {
			user_id: "user-123",
			department: "Software Development",
			active: true,
			member_status: "active",
			member_role: "Team Lead",
		} as
			| {
					user_id: string;
					department: string;
					active: boolean;
					member_status: string;
					member_role: string;
			  }
			| undefined,
	},
	sepaState: {
		sepa: {
			user_id: "user-123",
			iban: "DE89370400440532013000",
			bic: "COBADEFFXXX",
		} as { user_id: string; iban: string; bic: string } | undefined,
		isLoading: false,
	},
}));

vi.mock("../../../contexts/ToastContext", () => ({
	useToast: () => ({ showToast }),
}));

vi.mock("../../../hooks/useMemberData", () => ({
	useMemberData: () => memberState,
}));

vi.mock("../../../hooks/useSepaData", () => ({
	useSepaData: () => sepaState,
}));

vi.mock("../../../hooks/useIsAdmin", () => ({
	useIsAdmin: () => ({ isAdmin: false, isLoading: false }),
}));

vi.mock("../../../lib/supabaseClient", () => ({
	supabase: {
		auth: {
			getSession: vi.fn().mockResolvedValue({
				data: { session: { access_token: "test-token" } },
			}),
			signOut: vi.fn(),
		},
		storage: {
			from: vi.fn(() => ({
				uploadToSignedUrl: vi.fn().mockResolvedValue({ data: {}, error: null }),
			})),
		},
	},
}));

const pdfReceipt = new File(["%PDF-1.4"], "receipt.pdf", {
	type: "application/pdf",
});

function dropEvent(file: File): React.DragEvent<HTMLLabelElement> {
	return {
		preventDefault: () => {},
		dataTransfer: { files: [file] },
	} as unknown as React.DragEvent<HTMLLabelElement>;
}

function submitEvent(): React.FormEvent<HTMLFormElement> {
	return {
		preventDefault: () => {},
	} as React.FormEvent<HTMLFormElement>;
}

describe("useReimbursementForm", () => {
	beforeEach(() => {
		showToast.mockReset();
		memberState.member = {
			user_id: "user-123",
			department: "Software Development",
			active: true,
			member_status: "active",
			member_role: "Team Lead",
		};
		sepaState.sepa = {
			user_id: "user-123",
			iban: "DE89370400440532013000",
			bic: "COBADEFFXXX",
		};
		sepaState.isLoading = false;
		server.use(http.get("/api/reimbursements", () => HttpResponse.json([])));
		server.use(
			http.get("/api/reimbursements/exchange-rate", ({ request }) => {
				const url = new URL(request.url);
				const currency = url.searchParams.get("currency") ?? "USD";
				const amount = Number(url.searchParams.get("amount") ?? "0");
				const rate = 1.0856;
				return HttpResponse.json({
					currency,
					available: true,
					rate,
					rate_date: "2026-04-10",
					suggested_eur:
						amount > 0 ? Math.round((amount / rate) * 100) / 100 : null,
				});
			}),
		);
		server.use(
			http.post("/api/reimbursements/receipt-upload-url", () =>
				HttpResponse.json({
					bucket: "reimbursement-receipts",
					path: "user-123/receipt.pdf",
					token: "upload-token",
					signed_url: "https://storage.example/upload",
				}),
			),
		);
	});

	it("prefills department and bank details from profile data", async () => {
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);

		await waitFor(() =>
			expect(result.current.values.department).toBe("Software Development"),
		);
		expect(result.current.values.paymentIban).toBe("DE89370400440532013000");
		expect(result.current.values.paymentBic).toBe("COBADEFFXXX");
	});

	it("leaves the payment account blank for a member without saved bank details", async () => {
		// GET /api/sepa/:userId answers 200 with blank bank fields (not 404)
		// when the member never saved bank details.
		sepaState.sepa = { user_id: "user-123", iban: "", bic: "" };

		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);

		await waitFor(() =>
			expect(result.current.values.department).toBe("Software Development"),
		);
		expect(result.current.values.paymentIban).toBe("");
		expect(result.current.values.paymentBic).toBe("");
	});

	it("clears prefilled bank details when switching to invoice and restores them", async () => {
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		await waitFor(() =>
			expect(result.current.values.paymentIban).toBe("DE89370400440532013000"),
		);

		act(() => result.current.handleSubmissionTypeChange("invoice"));
		expect(result.current.values.paymentIban).toBe("");
		expect(result.current.values.paymentBic).toBe("");

		act(() => result.current.handleSubmissionTypeChange("reimbursement"));
		expect(result.current.values.paymentIban).toBe("DE89370400440532013000");
		expect(result.current.values.paymentBic).toBe("COBADEFFXXX");
	});

	it("discards a vendor invoice IBAN when switching back to reimbursement", async () => {
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		await waitFor(() =>
			expect(result.current.values.paymentIban).toBe("DE89370400440532013000"),
		);

		act(() => result.current.handleSubmissionTypeChange("invoice"));
		act(() => result.current.setField("paymentIban", "DE12500105170648489890"));
		act(() => result.current.setField("paymentBic", "INGDDEFFXXX"));

		act(() => result.current.handleSubmissionTypeChange("reimbursement"));
		expect(result.current.values.paymentIban).toBe("DE89370400440532013000");
		expect(result.current.values.paymentBic).toBe("COBADEFFXXX");
	});

	it("keeps a manually corrected reimbursement IBAN across a round trip through invoice", async () => {
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		await waitFor(() =>
			expect(result.current.values.paymentIban).toBe("DE89370400440532013000"),
		);

		act(() => result.current.setField("paymentIban", "DE02120300000000202051"));
		act(() => result.current.setField("paymentBic", "BYLADEM1001"));

		act(() => result.current.handleSubmissionTypeChange("invoice"));
		expect(result.current.values.paymentIban).toBe("");
		expect(result.current.values.paymentBic).toBe("");

		act(() => result.current.setField("paymentIban", "DE12500105170648489890"));
		act(() => result.current.setField("paymentBic", "INGDDEFFXXX"));

		act(() => result.current.handleSubmissionTypeChange("reimbursement"));
		expect(result.current.values.paymentIban).toBe("DE02120300000000202051");
		expect(result.current.values.paymentBic).toBe("BYLADEM1001");
	});

	it("preserves normal and invoice bank drafts when passing through Vivid", async () => {
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		await waitFor(() =>
			expect(result.current.values.paymentIban).toBe("DE89370400440532013000"),
		);

		act(() => result.current.setField("paymentIban", "DE02120300000000202051"));
		act(() => result.current.setField("paymentBic", "BYLADEM1001"));
		act(() => result.current.handleSubmissionTypeChange("invoice"));
		act(() => result.current.setField("paymentIban", "DE12500105170648489890"));
		act(() => result.current.setField("paymentBic", "INGDDEFFXXX"));
		act(() => result.current.handleSubmissionTypeChange("vivid_reimbursement"));
		expect(result.current.values.paymentIban).toBe("");
		expect(result.current.values.paymentBic).toBe("");

		act(() => result.current.handleSubmissionTypeChange("invoice"));
		expect(result.current.values.paymentIban).toBe("DE12500105170648489890");
		expect(result.current.values.paymentBic).toBe("INGDDEFFXXX");
		act(() => result.current.handleSubmissionTypeChange("reimbursement"));
		expect(result.current.values.paymentIban).toBe("DE02120300000000202051");
		expect(result.current.values.paymentBic).toBe("BYLADEM1001");
	});

	it("preserves a deliberately cleared reimbursement IBAN across a round trip through invoice", async () => {
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		await waitFor(() =>
			expect(result.current.values.paymentIban).toBe("DE89370400440532013000"),
		);

		act(() => result.current.setField("paymentIban", ""));
		act(() => result.current.setField("paymentBic", ""));

		act(() => result.current.handleSubmissionTypeChange("invoice"));
		act(() => result.current.handleSubmissionTypeChange("reimbursement"));

		expect(result.current.values.paymentIban).toBe("");
		expect(result.current.values.paymentBic).toBe("");
	});

	it("still prefills the profile IBAN if the member switches type before SEPA data loads", async () => {
		sepaState.sepa = undefined;
		sepaState.isLoading = true;

		const { result, rerender } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		expect(result.current.values.paymentIban).toBe("");

		act(() => result.current.handleSubmissionTypeChange("invoice"));
		expect(result.current.values.paymentIban).toBe("");

		sepaState.sepa = {
			user_id: "user-123",
			iban: "DE89370400440532013000",
			bic: "COBADEFFXXX",
		};
		sepaState.isLoading = false;
		rerender();

		act(() => result.current.handleSubmissionTypeChange("reimbursement"));
		expect(result.current.values.paymentIban).toBe("DE89370400440532013000");
		expect(result.current.values.paymentBic).toBe("COBADEFFXXX");
	});

	it("ignores empty submission-type changes", async () => {
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		await waitFor(() =>
			expect(result.current.values.department).toBe("Software Development"),
		);

		act(() => result.current.handleSubmissionTypeChange(""));
		expect(result.current.values.submissionType).toBe("reimbursement");
	});

	it("flags a department override warning", async () => {
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		await waitFor(() =>
			expect(result.current.values.department).toBe("Software Development"),
		);

		act(() => result.current.setField("department", "Community"));
		expect(result.current.showDepartmentWarning).toBe(true);
	});

	const parseReceiptResponse = (overrides: Record<string, unknown>) =>
		http.post("/api/reimbursements/parse-receipt", () =>
			HttpResponse.json({
				amount: null,
				currency: null,
				date: null,
				description: null,
				payment_iban: null,
				payment_bic: null,
				...overrides,
			}),
		);

	it("extracts receipt fields but never the amount", async () => {
		server.use(
			parseReceiptResponse({
				amount: 42.5,
				currency: "EUR",
				date: "2026-04-12",
				description: "Workshop snacks",
			}),
		);
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);

		await act(async () => {
			await result.current.handleReceiptDrop(dropEvent(pdfReceipt));
		});

		await waitFor(() =>
			expect(result.current.values.description).toBe("Workshop snacks"),
		);
		expect(result.current.values.amount).toBe("");
		expect(result.current.values.date).toBe("2026-04-12");
		expect(result.current.values.receipt?.fileName).toBe("receipt.pdf");
		expect(showToast).toHaveBeenCalledWith(
			"Receipt details extracted. Please review them and enter the amount.",
			"success",
		);
	});

	it("keeps an amount the member typed when a receipt is parsed", async () => {
		server.use(
			parseReceiptResponse({
				amount: 30,
				currency: "EUR",
				description: "Snacks",
			}),
		);
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		act(() => {
			result.current.setField("amount", "27.80");
		});

		await act(async () => {
			await result.current.handleReceiptDrop(dropEvent(pdfReceipt));
		});
		await waitFor(() =>
			expect(result.current.values.description).toBe("Snacks"),
		);
		expect(result.current.values.amount).toBe("27.80");
	});

	it("selects a foreign receipt currency but leaves both amounts empty", async () => {
		server.use(
			parseReceiptResponse({
				amount: 30,
				currency: "USD",
				date: "2026-04-12",
				description: "Conference ticket",
			}),
		);
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);

		await act(async () => {
			await result.current.handleReceiptDrop(dropEvent(pdfReceipt));
		});

		await waitFor(() =>
			expect(result.current.values.description).toBe("Conference ticket"),
		);
		expect(result.current.values.currency).toBe("USD");
		expect(result.current.values.amount).toBe("");
		expect(result.current.values.amountEur).toBe("");
		expect(showToast).toHaveBeenCalledWith(
			expect.stringContaining("enter the amount yourself"),
			"warning",
		);
	});

	it("drops the euro amount entered for the old currency when a receipt changes it", async () => {
		server.use(
			parseReceiptResponse({ currency: "EUR", description: "Snacks" }),
		);
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		act(() => {
			result.current.setField("currency", "USD");
		});
		act(() => {
			result.current.setField("amountEur", "100");
		});

		await act(async () => {
			await result.current.handleReceiptDrop(dropEvent(pdfReceipt));
		});
		await waitFor(() =>
			expect(result.current.values.description).toBe("Snacks"),
		);
		expect(result.current.values.currency).toBe("EUR");
		expect(result.current.values.amountEur).toBe("");
	});

	it("warns instead of the success toast when the receipt's currency is unrecognized", async () => {
		server.use(
			parseReceiptResponse({
				currency_unrecognized: true,
				description: "Conference ticket",
			}),
		);
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);

		await act(async () => {
			await result.current.handleReceiptDrop(dropEvent(pdfReceipt));
		});

		await waitFor(() =>
			expect(result.current.values.description).toBe("Conference ticket"),
		);
		expect(result.current.values.amount).toBe("");
		expect(showToast).toHaveBeenCalledWith(
			expect.stringContaining("currency is unclear"),
			"warning",
		);
		expect(showToast).not.toHaveBeenCalledWith(expect.anything(), "success");
	});

	it("keeps an amount the member typed when extraction fails", async () => {
		server.use(
			http.post("/api/reimbursements/parse-receipt", () =>
				HttpResponse.json({ message: "parse failed" }, { status: 500 }),
			),
		);
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		act(() => {
			result.current.setField("amount", "27.80");
		});

		await act(async () => {
			await result.current.handleReceiptDrop(dropEvent(pdfReceipt));
		});
		await waitFor(() =>
			expect(showToast).toHaveBeenCalledWith(
				expect.stringContaining("automatic extraction failed"),
				"warning",
			),
		);
		expect(result.current.values.amount).toBe("27.80");
	});

	describe("euro amount of a foreign-currency request", () => {
		it("suggests the ECB amount for an invoice", async () => {
			const { result } = renderHookWithClient(() =>
				useReimbursementForm("user-123"),
			);

			act(() => {
				result.current.handleSubmissionTypeChange("invoice");
				result.current.setField("currency", "USD");
				result.current.setField("amount", "120");
				result.current.setField("date", "2026-04-12");
			});

			await waitFor(() =>
				expect(result.current.values.amountEur).toBe("110.54"),
			);
			expect(result.current.fxHint).toMatch(/1 EUR = 1\.0856 USD/);
		});

		it("does not overwrite a member-edited euro amount when the rate refreshes", async () => {
			const { result } = renderHookWithClient(() =>
				useReimbursementForm("user-123"),
			);

			act(() => {
				result.current.handleSubmissionTypeChange("invoice");
				result.current.setField("currency", "USD");
				result.current.setField("amount", "120");
				result.current.setField("date", "2026-04-12");
			});
			await waitFor(() =>
				expect(result.current.values.amountEur).toBe("110.54"),
			);

			act(() => {
				result.current.setField("amountEur", "115");
			});
			act(() => {
				result.current.setField("amount", "130");
			});
			await waitFor(() =>
				expect(result.current.fxHint).toMatch(/1 EUR = 1\.0856 USD/),
			);
			expect(result.current.values.amountEur).toBe("115");
		});

		it.each([
			"reimbursement",
			"vivid_reimbursement",
		] as const)("leaves the euro amount empty for %s and skips the rate lookup", async (submissionType) => {
			let lookups = 0;
			server.use(
				http.get("/api/reimbursements/exchange-rate", () => {
					lookups += 1;
					return HttpResponse.json({});
				}),
			);
			const { result } = renderHookWithClient(() =>
				useReimbursementForm("user-123"),
			);

			act(() => {
				result.current.handleSubmissionTypeChange(submissionType);
				result.current.setField("currency", "USD");
				result.current.setField("amount", "120");
				result.current.setField("date", "2026-04-12");
			});
			// Give an (unwanted) lookup the time it would need to land.
			await new Promise((resolve) => setTimeout(resolve, 50));

			expect(lookups).toBe(0);
			expect(result.current.values.amountEur).toBe("");
			expect(result.current.fxHint).toBeNull();
		});

		it("drops the ECB estimate when switching an invoice to a reimbursement", async () => {
			const { result } = renderHookWithClient(() =>
				useReimbursementForm("user-123"),
			);
			act(() => {
				result.current.handleSubmissionTypeChange("invoice");
				result.current.setField("currency", "USD");
				result.current.setField("amount", "120");
				result.current.setField("date", "2026-04-12");
			});
			await waitFor(() =>
				expect(result.current.values.amountEur).toBe("110.54"),
			);

			act(() => result.current.handleSubmissionTypeChange("reimbursement"));

			expect(result.current.values.amountEur).toBe("");
		});

		it("keeps a typed euro amount when switching type", async () => {
			const { result } = renderHookWithClient(() =>
				useReimbursementForm("user-123"),
			);
			act(() => {
				result.current.setField("currency", "USD");
			});
			act(() => {
				result.current.setField("amountEur", "99.10");
			});

			act(() => result.current.handleSubmissionTypeChange("invoice"));

			expect(result.current.values.amountEur).toBe("99.10");
		});
	});

	it("does not apply parsed bank details while a Vivid draft is active", async () => {
		server.use(
			http.post("/api/reimbursements/parse-receipt", () =>
				HttpResponse.json({
					amount: 42.5,
					date: "2026-04-12",
					description: "Virtual card purchase",
					payment_iban: "DE89370400440532013000",
					payment_bic: "COBADEFFXXX",
				}),
			),
		);
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);

		await waitFor(() => expect(result.current.canSubmitVivid).toBe(true));
		act(() => result.current.handleSubmissionTypeChange("vivid_reimbursement"));
		await act(async () => {
			await result.current.handleReceiptDrop(dropEvent(pdfReceipt));
		});

		await waitFor(() =>
			expect(result.current.values.description).toBe("Virtual card purchase"),
		);
		expect(result.current.values.paymentIban).toBe("");
		expect(result.current.values.paymentBic).toBe("");

		// The payee details are kept for Invoice rather than dropped.
		act(() => result.current.handleSubmissionTypeChange("invoice"));
		expect(result.current.values.paymentIban).toBe("DE89370400440532013000");
		expect(result.current.values.paymentBic).toBe("COBADEFFXXX");
	});

	describe("parsed payee bank details (#282)", () => {
		const VENDOR_IBAN = "DE12500105170648489890";
		const VENDOR_BIC = "INGDDEFFXXX";
		const PROFILE_IBAN = "DE89370400440532013000";
		const PROFILE_BIC = "COBADEFFXXX";

		function mockVendorInvoiceParse(gate?: Promise<void>): {
			wasRequested: () => boolean;
		} {
			let requested = false;
			server.use(
				http.post("/api/reimbursements/parse-receipt", async () => {
					requested = true;
					await gate;
					return HttpResponse.json({
						amount: 180,
						date: "2026-05-02",
						description: "Venue rental",
						payment_iban: VENDOR_IBAN,
						payment_bic: VENDOR_BIC,
					});
				}),
			);
			return { wasRequested: () => requested };
		}

		function deferred(): { promise: Promise<void>; resolve: () => void } {
			let resolve: () => void = () => {};
			const promise = new Promise<void>((settle) => {
				resolve = settle;
			});
			return { promise, resolve };
		}

		it("fills the invoice fields when Invoice is selected before upload", async () => {
			mockVendorInvoiceParse();
			const { result } = renderHookWithClient(() =>
				useReimbursementForm("user-123"),
			);
			await waitFor(() =>
				expect(result.current.values.paymentIban).toBe(PROFILE_IBAN),
			);

			act(() => result.current.handleSubmissionTypeChange("invoice"));
			await act(async () => {
				await result.current.handleReceiptDrop(dropEvent(pdfReceipt));
			});

			await waitFor(() =>
				expect(result.current.values.paymentIban).toBe(VENDOR_IBAN),
			);
			expect(result.current.values.paymentBic).toBe(VENDOR_BIC);
			expect(result.current.values.description).toBe("Venue rental");
		});

		it("keeps the profile IBAN on a reimbursement and hands the parsed IBAN to Invoice", async () => {
			mockVendorInvoiceParse();
			const { result } = renderHookWithClient(() =>
				useReimbursementForm("user-123"),
			);
			await waitFor(() =>
				expect(result.current.values.paymentIban).toBe(PROFILE_IBAN),
			);

			// The reported flow: upload the invoice first (Reimbursement is the
			// default), then pick Invoice.
			await act(async () => {
				await result.current.handleReceiptDrop(dropEvent(pdfReceipt));
			});
			await waitFor(() =>
				expect(result.current.values.description).toBe("Venue rental"),
			);
			expect(result.current.values.submissionType).toBe("reimbursement");
			expect(result.current.values.paymentIban).toBe(PROFILE_IBAN);
			expect(result.current.values.paymentBic).toBe(PROFILE_BIC);

			act(() => result.current.handleSubmissionTypeChange("invoice"));
			expect(result.current.values.paymentIban).toBe(VENDOR_IBAN);
			expect(result.current.values.paymentBic).toBe(VENDOR_BIC);

			act(() => result.current.handleSubmissionTypeChange("reimbursement"));
			expect(result.current.values.paymentIban).toBe(PROFILE_IBAN);
			expect(result.current.values.paymentBic).toBe(PROFILE_BIC);

			act(() => result.current.handleSubmissionTypeChange("invoice"));
			expect(result.current.values.paymentIban).toBe(VENDOR_IBAN);
		});

		it("routes the parsed IBAN to Invoice when the member switches to it mid-parse", async () => {
			const gate = deferred();
			const parse = mockVendorInvoiceParse(gate.promise);
			const { result } = renderHookWithClient(() =>
				useReimbursementForm("user-123"),
			);
			await waitFor(() =>
				expect(result.current.values.paymentIban).toBe(PROFILE_IBAN),
			);

			act(() => result.current.handleReceiptDrop(dropEvent(pdfReceipt)));
			await waitFor(() => expect(parse.wasRequested()).toBe(true));
			act(() => result.current.handleSubmissionTypeChange("invoice"));
			expect(result.current.values.paymentIban).toBe("");

			await act(async () => {
				gate.resolve();
			});

			await waitFor(() =>
				expect(result.current.values.paymentIban).toBe(VENDOR_IBAN),
			);
			expect(result.current.values.paymentBic).toBe(VENDOR_BIC);
			act(() => result.current.handleSubmissionTypeChange("reimbursement"));
			expect(result.current.values.paymentIban).toBe(PROFILE_IBAN);
		});

		it("keeps the parsed IBAN for Invoice when the member leaves Invoice mid-parse", async () => {
			const gate = deferred();
			const parse = mockVendorInvoiceParse(gate.promise);
			const { result } = renderHookWithClient(() =>
				useReimbursementForm("user-123"),
			);
			await waitFor(() =>
				expect(result.current.values.paymentIban).toBe(PROFILE_IBAN),
			);

			act(() => result.current.handleSubmissionTypeChange("invoice"));
			act(() => result.current.handleReceiptDrop(dropEvent(pdfReceipt)));
			await waitFor(() => expect(parse.wasRequested()).toBe(true));
			act(() => result.current.handleSubmissionTypeChange("reimbursement"));

			await act(async () => {
				gate.resolve();
			});

			await waitFor(() =>
				expect(result.current.values.description).toBe("Venue rental"),
			);
			expect(result.current.values.paymentIban).toBe(PROFILE_IBAN);
			expect(result.current.values.paymentBic).toBe(PROFILE_BIC);

			act(() => result.current.handleSubmissionTypeChange("invoice"));
			expect(result.current.values.paymentIban).toBe(VENDOR_IBAN);
			expect(result.current.values.paymentBic).toBe(VENDOR_BIC);
		});
	});

	it("warns when receipt parsing fails but keeps the attachment", async () => {
		server.use(
			http.post("/api/reimbursements/parse-receipt", () =>
				HttpResponse.json({ message: "parse failed" }, { status: 500 }),
			),
		);
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);

		await act(async () => {
			await result.current.handleReceiptDrop(dropEvent(pdfReceipt));
		});

		await waitFor(() =>
			expect(result.current.values.receipt?.fileName).toBe("receipt.pdf"),
		);
		expect(showToast).toHaveBeenCalledWith(
			expect.stringContaining("automatic extraction failed"),
			"warning",
		);
	});

	it("rejects disallowed receipt types", async () => {
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);

		const badFile = new File(["x"], "note.txt", { type: "text/plain" });
		await act(async () => {
			await result.current.handleReceiptDrop(dropEvent(badFile));
		});

		await waitFor(() =>
			expect(result.current.errors.receiptFile).toBe(
				"Upload a PDF, JPG, or PNG receipt.",
			),
		);
		expect(result.current.values.receipt).toBeNull();
	});

	it("blocks submit and surfaces errors when required fields are missing", async () => {
		let posted = false;
		server.use(
			http.post("/api/reimbursements", () => {
				posted = true;
				return HttpResponse.json({});
			}),
		);
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		await waitFor(() =>
			expect(result.current.values.department).toBe("Software Development"),
		);

		await act(async () => {
			await result.current.handleSubmit(submitEvent());
		});

		expect(result.current.errors.amount).toBe("Enter a positive amount.");
		expect(result.current.errors.receiptFile).toBe("Attach a receipt.");
		expect(posted).toBe(false);
	});

	it("submits a complete request and resets the form to profile defaults", async () => {
		let body: CreateReimbursementRequestPayload | null = null;
		server.use(
			http.post("/api/reimbursements/parse-receipt", () =>
				HttpResponse.json({
					amount: null,
					date: null,
					description: null,
					payment_iban: null,
					payment_bic: null,
				}),
			),
			http.post("/api/reimbursements", async ({ request }) => {
				body = (await request.json()) as CreateReimbursementRequestPayload;
				return HttpResponse.json({ id: "new" });
			}),
		);
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		await waitFor(() =>
			expect(result.current.values.paymentIban).toBe("DE89370400440532013000"),
		);

		await act(async () => {
			await result.current.handleReceiptDrop(dropEvent(pdfReceipt));
		});
		await waitFor(() =>
			expect(result.current.values.receipt?.fileName).toBe("receipt.pdf"),
		);

		act(() => result.current.setField("amount", "42.50"));
		act(() => result.current.setField("date", "2026-04-12"));
		act(() => result.current.setField("description", "  Snacks  "));

		await act(async () => {
			await result.current.handleSubmit(submitEvent());
		});

		await waitFor(() => expect(body).not.toBeNull());
		const sent = body as CreateReimbursementRequestPayload | null;
		expect(sent?.amount).toBe(42.5);
		expect(sent?.description).toBe("Snacks");
		expect(sent?.submission_type).toBe("reimbursement");
		expect(sent?.receipt_filename).toBe("receipt.pdf");
		expect(sent?.receipt_storage_bucket).toBe("reimbursement-receipts");
		expect(sent?.receipt_storage_path).toBe("user-123/receipt.pdf");
		expect(sent?.receipt_size_bytes).toBe(8);
		expect(showToast).toHaveBeenCalledWith(
			"Reimbursement request submitted.",
			"success",
		);
		expect(result.current.values.receipt).toBeNull();
		expect(result.current.values.amount).toBe("");
		expect(result.current.values.department).toBe("Software Development");
	});

	it("toasts an error when submission fails", async () => {
		server.use(
			http.post("/api/reimbursements/parse-receipt", () =>
				HttpResponse.json({
					amount: null,
					date: null,
					description: null,
					payment_iban: null,
					payment_bic: null,
				}),
			),
			http.post("/api/reimbursements", () =>
				HttpResponse.json({ message: "nope" }, { status: 500 }),
			),
		);
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		await waitFor(() =>
			expect(result.current.values.paymentIban).toBe("DE89370400440532013000"),
		);

		await act(async () => {
			await result.current.handleReceiptDrop(dropEvent(pdfReceipt));
		});
		await waitFor(() =>
			expect(result.current.values.receipt?.fileName).toBe("receipt.pdf"),
		);
		act(() => result.current.setField("amount", "10"));
		act(() => result.current.setField("date", "2026-04-12"));
		act(() => result.current.setField("description", "Snacks"));

		await act(async () => {
			await result.current.handleSubmit(submitEvent());
		});

		await waitFor(() =>
			expect(showToast).toHaveBeenCalledWith(
				expect.stringContaining("Error submitting reimbursement request"),
				"error",
			),
		);
	});

	it("does not process a dropped receipt while busy", async () => {
		let parseHits = 0;
		server.use(
			http.post("/api/reimbursements/parse-receipt", () => {
				parseHits += 1;
				return HttpResponse.json({
					amount: null,
					date: null,
					description: null,
					payment_iban: null,
					payment_bic: null,
				});
			}),
		);
		const { result } = renderHookWithClient(() =>
			useReimbursementForm("user-123"),
		);
		await waitFor(() =>
			expect(result.current.values.department).toBe("Software Development"),
		);

		await act(async () => {
			await result.current.handleReceiptDrop(dropEvent(pdfReceipt));
		});

		await waitFor(() => expect(parseHits).toBe(1));
		expect(result.current.isReceiptBusy).toBe(false);
	});
});
