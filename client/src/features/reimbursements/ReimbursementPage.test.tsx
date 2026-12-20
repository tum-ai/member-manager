import type { User } from "@supabase/supabase-js";
import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ReimbursementPage from "./ReimbursementPage";

interface TestMember {
	user_id: string;
	department: string;
	active: boolean;
	member_status: string;
	member_role: string;
}

const {
	createRequestAsync,
	uploadReceiptAsync,
	parseReceiptAsync,
	openReceiptAsync,
	downloadReceiptAsync,
	showToast,
	adminState,
	departmentState,
	hookState,
	memberState,
	sepaState,
} = vi.hoisted(() => ({
	createRequestAsync: vi.fn(),
	uploadReceiptAsync: vi.fn(),
	parseReceiptAsync: vi.fn(),
	openReceiptAsync: vi.fn(),
	downloadReceiptAsync: vi.fn(),
	showToast: vi.fn(),
	adminState: {
		isAdmin: false,
		isLoading: false,
	},
	departmentState: {
		department: null as string | null,
		requests: [] as unknown[],
		page: 1,
		pageCount: 1,
		goToPage: vi.fn(),
		isChangingPage: false,
		isLoading: false,
		error: null as Error | null,
	},
	hookState: {
		requests: [] as unknown[],
		isLoading: false,
		error: null as Error | null,
		isCreating: false,
		isUploadingReceipt: false,
		isParsingReceipt: false,
	},
	memberState: {
		member: {
			user_id: "user-123",
			department: "Software Development",
			active: true,
			member_status: "active",
			member_role: "Team Lead",
		} as TestMember | undefined,
		isLoading: false,
		error: null as Error | null,
	},
	sepaState: {
		sepa: {
			user_id: "user-123",
			iban: "DE89370400440532013000",
			bic: "COBADEFFXXX",
			bank_name: "Commerzbank",
			mandate_agreed: true,
			privacy_agreed: true,
			data_privacy_notice_agreed: true,
		},
		isLoading: false,
		error: null as Error | null,
	},
}));

vi.mock("../../hooks/useReimbursementRequests", () => ({
	useReimbursementRequests: () => ({
		requests: hookState.requests,
		isLoading: hookState.isLoading,
		error: hookState.error,
		createRequestAsync,
		isCreating: hookState.isCreating,
		uploadReceiptAsync,
		isUploadingReceipt: hookState.isUploadingReceipt,
		parseReceiptAsync,
		isParsingReceipt: hookState.isParsingReceipt,
		openReceiptAsync,
		isOpeningReceipt: false,
		downloadReceiptAsync,
		isDownloadingReceipt: false,
	}),
}));

vi.mock("./hooks/useDepartmentReimbursements", () => ({
	useDepartmentReimbursements: () => departmentState,
}));

vi.mock("../../contexts/ToastContext", () => ({
	useToast: () => ({
		showToast,
	}),
}));

vi.mock("../../hooks/useMemberData", () => ({
	useMemberData: () => memberState,
}));

vi.mock("../../hooks/useSepaData", () => ({
	useSepaData: () => sepaState,
}));

vi.mock("../../hooks/useIsAdmin", () => ({
	useIsAdmin: () => adminState,
}));

const mockUser = {
	id: "user-123",
	email: "user@test.com",
} as User;

function renderPage() {
	return render(
		<MemoryRouter>
			<ReimbursementPage user={mockUser} />
		</MemoryRouter>,
	);
}

async function uploadReceipt(
	user: ReturnType<typeof userEvent.setup>,
	container: HTMLElement,
) {
	const input = container.querySelector(
		'input[type="file"]',
	) as HTMLInputElement | null;
	if (!input) throw new Error("Receipt input not found");
	const receipt = new File(["%PDF-1.4"], "receipt.pdf", {
		type: "application/pdf",
	});
	await user.upload(input, receipt);
	await screen.findByText("receipt.pdf");
}

async function fillBaseRequest(user: ReturnType<typeof userEvent.setup>) {
	await user.type(screen.getByLabelText(/amount/i), "42.50");
	await user.type(screen.getByLabelText(/date/i), "2026-04-12");
	await user.type(
		screen.getByLabelText(/description/i),
		"Snacks for onboarding workshop guests",
	);
}

describe("ReimbursementPage", () => {
	beforeEach(() => {
		createRequestAsync.mockReset();
		uploadReceiptAsync.mockReset();
		uploadReceiptAsync.mockResolvedValue({
			fileName: "receipt.pdf",
			mimeType: "application/pdf",
			sizeBytes: 8,
			storageBucket: "reimbursement-receipts",
			storagePath: "user-123/receipt.pdf",
		});
		parseReceiptAsync.mockReset();
		parseReceiptAsync.mockResolvedValue({});
		openReceiptAsync.mockReset();
		openReceiptAsync.mockResolvedValue(new Blob());
		downloadReceiptAsync.mockReset();
		downloadReceiptAsync.mockResolvedValue(new Blob());
		showToast.mockReset();
		hookState.requests = [];
		hookState.isLoading = false;
		hookState.error = null;
		hookState.isCreating = false;
		hookState.isUploadingReceipt = false;
		hookState.isParsingReceipt = false;
		departmentState.department = null;
		departmentState.requests = [];
		departmentState.isLoading = false;
		departmentState.error = null;
		memberState.member = {
			user_id: "user-123",
			department: "Software Development",
			active: true,
			member_status: "active",
			member_role: "Team Lead",
		};
		memberState.isLoading = false;
		memberState.error = null;
		sepaState.sepa = {
			user_id: "user-123",
			iban: "DE89370400440532013000",
			bic: "COBADEFFXXX",
			bank_name: "Commerzbank",
			mandate_agreed: true,
			privacy_agreed: true,
			data_privacy_notice_agreed: true,
		};
		sepaState.isLoading = false;
		sepaState.error = null;
		adminState.isAdmin = false;
		adminState.isLoading = false;
	});

	it("shows Vivid only after an eligible active leadership role resolves", () => {
		const view = renderPage();

		expect(screen.getByRole("radio", { name: "Vivid" })).toBeVisible();

		adminState.isLoading = true;
		view.rerender(
			<MemoryRouter>
				<ReimbursementPage user={mockUser} />
			</MemoryRouter>,
		);
		expect(
			screen.queryByRole("radio", { name: "Vivid" }),
		).not.toBeInTheDocument();
	});

	it("hides Vivid for inactive leadership members", () => {
		memberState.member = {
			user_id: "user-123",
			department: "Software Development",
			active: false,
			member_status: "alumni",
			member_role: "Team Lead",
		};
		renderPage();

		expect(
			screen.queryByRole("radio", { name: "Vivid" }),
		).not.toBeInTheDocument();
	});

	it("shows Vivid for an admin even while member details are loading", () => {
		adminState.isAdmin = true;
		memberState.member = undefined;
		memberState.isLoading = true;
		renderPage();

		expect(screen.getByRole("radio", { name: "Vivid" })).toBeVisible();
	});

	it("prefills the department from the member profile and warns on overrides", async () => {
		const user = userEvent.setup();
		renderPage();

		expect(
			screen.getByRole("combobox", { name: /department/i }),
		).toHaveTextContent("Software Development");
		expect(screen.getByLabelText(/iban/i)).toHaveValue(
			"DE89 3704 0044 0532 0130 00",
		);
		expect(screen.getByLabelText(/bic/i)).toHaveValue("COBADEFFXXX");

		await user.click(screen.getByRole("radio", { name: /^invoice$/i }));
		expect(screen.getByLabelText(/iban/i)).toHaveValue("");
		expect(screen.getByLabelText(/bic/i)).toHaveValue("");
		await user.click(screen.getByRole("radio", { name: /^reimbursement$/i }));
		expect(screen.getByLabelText(/iban/i)).toHaveValue(
			"DE89 3704 0044 0532 0130 00",
		);
		expect(screen.getByLabelText(/bic/i)).toHaveValue("COBADEFFXXX");

		await user.click(screen.getByRole("combobox", { name: /department/i }));
		await user.click(await screen.findByRole("option", { name: "Community" }));

		expect(
			await screen.findByText(/different from your member department/i),
		).toBeInTheDocument();
	}, 30_000);

	it("puts the type and receipt upload before the details and lets users correct extracted fields", async () => {
		parseReceiptAsync.mockResolvedValueOnce({
			amount: 42.5,
			date: "2026-04-12",
			description: "Workshop snacks",
			payment_iban: "DE89370400440532013000",
			payment_bic: "COBADEFFXXX",
		});
		const user = userEvent.setup();
		const { container } = renderPage();

		const typeToggle = screen.getByRole("group", { name: "Submission type" });
		const receiptButton = screen.getByText(/drag & drop your receipt/i);
		const amountInput = screen.getByLabelText(/amount/i);
		expect(
			typeToggle.compareDocumentPosition(receiptButton) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			receiptButton.compareDocumentPosition(amountInput) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();

		await uploadReceipt(user, container);

		await waitFor(() =>
			expect(screen.getByLabelText(/description/i)).toHaveValue(
				"Workshop snacks",
			),
		);
		expect(screen.getByLabelText(/date/i)).toHaveValue("2026-04-12");
		// The parsed total is never taken over; the member enters it.
		expect(screen.getByLabelText(/amount/i)).toHaveValue(null);

		await user.type(screen.getByLabelText(/amount/i), "43");
		expect(screen.getByLabelText(/amount/i)).toHaveValue(43);
	});

	it("keeps an IBAN parsed from an invoice uploaded before choosing Invoice (#282)", async () => {
		createRequestAsync.mockResolvedValueOnce({});
		parseReceiptAsync.mockResolvedValueOnce({
			amount: 180,
			date: "2026-05-02",
			description: "Venue rental",
			payment_iban: "DE12500105170648489890",
			payment_bic: "INGDDEFFXXX",
		});
		const user = userEvent.setup();
		const { container } = renderPage();

		// Upload first with the default type, as reported, then pick Invoice.
		await uploadReceipt(user, container);
		await waitFor(() =>
			expect(screen.getByLabelText(/description/i)).toHaveValue("Venue rental"),
		);
		expect(screen.getByLabelText(/iban/i)).toHaveValue(
			"DE89 3704 0044 0532 0130 00",
		);

		await user.click(screen.getByRole("radio", { name: /^invoice$/i }));
		expect(screen.getByLabelText(/iban/i)).toHaveValue(
			"DE12 5001 0517 0648 4898 90",
		);
		expect(screen.getByLabelText(/bic/i)).toHaveValue("INGDDEFFXXX");

		// The member's own payout IBAN is untouched by the vendor's.
		await user.click(screen.getByRole("radio", { name: /^reimbursement$/i }));
		expect(screen.getByLabelText(/iban/i)).toHaveValue(
			"DE89 3704 0044 0532 0130 00",
		);

		await user.click(screen.getByRole("radio", { name: /^invoice$/i }));
		await user.type(screen.getByLabelText(/amount/i), "180");
		await user.click(screen.getByRole("button", { name: /submit request/i }));

		await waitFor(() => expect(createRequestAsync).toHaveBeenCalledTimes(1));
		expect(createRequestAsync).toHaveBeenCalledWith(
			expect.objectContaining({
				submission_type: "invoice",
				payment_iban: "DE12500105170648489890",
				payment_bic: "INGDDEFFXXX",
			}),
		);
	});

	it("submits Vivid without bank fields or parsed bank autofill", async () => {
		createRequestAsync.mockResolvedValueOnce({});
		parseReceiptAsync.mockResolvedValueOnce({
			amount: 42.5,
			date: "2026-04-12",
			description: "Virtual card purchase",
			payment_iban: "DE89370400440532013000",
			payment_bic: "COBADEFFXXX",
		});
		const user = userEvent.setup();
		const { container } = renderPage();

		await user.click(screen.getByRole("radio", { name: "Vivid" }));
		expect(screen.queryByLabelText(/iban/i)).not.toBeInTheDocument();
		expect(screen.queryByLabelText(/bic/i)).not.toBeInTheDocument();
		await fillBaseRequest(user);
		await uploadReceipt(user, container);
		await waitFor(() =>
			expect(screen.getByLabelText(/description/i)).toHaveValue(
				"Virtual card purchase",
			),
		);
		expect(screen.queryByLabelText(/iban/i)).not.toBeInTheDocument();
		expect(screen.queryByLabelText(/bic/i)).not.toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: /submit request/i }));

		await waitFor(() => expect(createRequestAsync).toHaveBeenCalledTimes(1));
		const payload = createRequestAsync.mock.calls[0]?.[0] as Record<
			string,
			unknown
		>;
		expect(payload.submission_type).toBe("vivid_reimbursement");
		expect(payload).not.toHaveProperty("payment_iban");
		expect(payload).not.toHaveProperty("payment_bic");
	});

	it("requires IBAN and BIC for reimbursements", async () => {
		const user = userEvent.setup();
		const { container } = renderPage();

		await fillBaseRequest(user);
		await uploadReceipt(user, container);
		await user.clear(screen.getByLabelText(/iban/i));
		await user.clear(screen.getByLabelText(/bic/i));
		await user.click(screen.getByRole("button", { name: /submit request/i }));

		expect(await screen.findByText(/iban is required/i)).toBeInTheDocument();
		expect(screen.getByText(/bic is required/i)).toBeInTheDocument();
		expect(createRequestAsync).not.toHaveBeenCalled();
	}, 30_000);

	it("submits after the prefilled IBAN is re-entered unchanged", async () => {
		// Mirrors e2e/reimbursement-submit-review.spec.ts, whose Playwright
		// `fill()` selects the grouped profile IBAN and inserts the same IBAN.
		createRequestAsync.mockResolvedValueOnce({});
		const user = userEvent.setup();
		const { container } = renderPage();

		await uploadReceipt(user, container);
		await fillBaseRequest(user);
		await user.tripleClick(screen.getByLabelText(/iban/i));
		await user.paste("DE89370400440532013000");
		await user.click(screen.getByRole("button", { name: /submit request/i }));

		await waitFor(() => expect(createRequestAsync).toHaveBeenCalledTimes(1));
		expect(createRequestAsync).toHaveBeenCalledWith(
			expect.objectContaining({
				submission_type: "reimbursement",
				payment_iban: "DE89370400440532013000",
			}),
		);
		expect(screen.queryByText(/enter a valid iban/i)).not.toBeInTheDocument();
	}, 30_000);

	it("submits invoice payout details instead of profile bank details", async () => {
		createRequestAsync.mockResolvedValueOnce({});
		const user = userEvent.setup();
		const { container } = renderPage();

		fireEvent.click(screen.getByRole("radio", { name: /^invoice$/i }));
		fireEvent.change(screen.getByLabelText(/amount/i), {
			target: { value: "42.50" },
		});
		fireEvent.change(screen.getByLabelText(/date/i), {
			target: { value: "2026-04-12" },
		});
		fireEvent.change(screen.getByLabelText(/description/i), {
			target: { value: "Snacks for onboarding workshop guests" },
		});
		await uploadReceipt(user, container);
		fireEvent.change(screen.getByLabelText(/iban/i), {
			target: { value: "DE12500105170648489890" },
		});
		fireEvent.change(screen.getByLabelText(/bic/i), {
			target: { value: "INGDDEFFXXX" },
		});
		fireEvent.click(screen.getByRole("button", { name: /submit request/i }));

		await waitFor(() => expect(createRequestAsync).toHaveBeenCalledTimes(1));
		expect(createRequestAsync).toHaveBeenCalledWith(
			expect.objectContaining({
				submission_type: "invoice",
				payment_iban: "DE12500105170648489890",
				payment_bic: "INGDDEFFXXX",
				receipt_filename: "receipt.pdf",
				receipt_mime_type: "application/pdf",
				receipt_storage_bucket: "reimbursement-receipts",
				receipt_storage_path: "user-123/receipt.pdf",
			}),
		);
		expect(showToast).toHaveBeenCalledWith(
			"Reimbursement request submitted.",
			"success",
		);
	});

	it("requires a receipt before submitting", async () => {
		const user = userEvent.setup();
		renderPage();

		await user.click(screen.getByRole("radio", { name: /^invoice$/i }));
		await fillBaseRequest(user);
		await user.click(screen.getByRole("button", { name: /submit request/i }));

		expect(await screen.findByText(/attach a receipt/i)).toBeInTheDocument();
		expect(createRequestAsync).not.toHaveBeenCalled();
	});

	it("allows concise descriptions", async () => {
		createRequestAsync.mockResolvedValueOnce({});
		const user = userEvent.setup();
		const { container } = renderPage();

		await user.type(screen.getByLabelText(/amount/i), "42.50");
		await user.type(screen.getByLabelText(/date/i), "2026-04-12");
		await user.type(screen.getByLabelText(/description/i), "Workshop snacks");
		await uploadReceipt(user, container);
		await user.click(screen.getByRole("button", { name: /submit request/i }));

		await waitFor(() => expect(createRequestAsync).toHaveBeenCalledTimes(1));
		expect(createRequestAsync).toHaveBeenCalledWith(
			expect.objectContaining({
				description: "Workshop snacks",
			}),
		);
	});

	it("displays existing requests as dated rows with type and status badges", () => {
		hookState.requests = [
			{
				id: "request-1",
				user_id: "user-123",
				amount: 120,
				date: "2026-04-20",
				description: "Workshop catering",
				department: "Legal & Finance",
				submission_type: "invoice",
				status: "requested",
				approval_status: "pending",
				payment_status: "to_be_paid",
				receipt_filename: "invoice.pdf",
				created_at: "2026-04-14T10:00:00Z",
			},
			{
				id: "request-2",
				user_id: "user-123",
				amount: 35,
				date: "2026-04-14",
				description: "Taxi ride",
				department: "Community",
				submission_type: "reimbursement",
				status: "requested",
				approval_status: "approved",
				payment_status: "to_be_paid",
				receipt_filename: "taxi.pdf",
				created_at: "2026-04-20T10:00:00Z",
			},
		];

		renderPage();

		expect(
			screen.queryByRole("heading", { name: "Workshop catering" }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("heading", { name: "Taxi ride" }),
		).not.toBeInTheDocument();
		// Department names must not appear as visible text in the request rows.
		// (The form's department Select renders hidden native <option>s for these
		// names, so scope the check to the "Existing requests" list.)
		const requestsList = screen
			.getByRole("heading", { name: "Existing requests" })
			.closest("div") as HTMLElement;
		expect(
			within(requestsList).queryByText(/legal & finance/i),
		).not.toBeInTheDocument();
		expect(
			within(requestsList).queryByText(/community/i),
		).not.toBeInTheDocument();
		expect(screen.getByText("Invoice request")).toBeInTheDocument();
		expect(screen.getByText("Reimbursement request")).toBeInTheDocument();
		expect(screen.getByText("Pending")).toBeInTheDocument();
		expect(screen.getByText("Approved")).toBeInTheDocument();
		expect(screen.getByText(/invoice\.pdf/i)).toBeInTheDocument();
		expect(screen.getByText("Taxi ride")).toBeInTheDocument();
		expect(
			screen
				.getByText("14 Apr 2026")
				.compareDocumentPosition(screen.getByText("20 Apr 2026")) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it("lists what the member's department already submitted, below the form", () => {
		departmentState.department = "Makeathon";
		departmentState.requests = [
			{
				id: "department-1",
				requester_name: "Ada Lovelace",
				is_own: false,
				amount: 480,
				date: "2026-04-18",
				description: "Venue deposit",
				submission_type: "invoice",
				status: "requested",
				approval_status: "pending",
				first_approved_at: null,
				payment_status: "to_be_paid",
				created_at: "2026-04-18T10:00:00Z",
			},
		];

		renderPage();

		const heading = screen.getByRole("heading", { name: "Makeathon requests" });
		const section = heading.closest("div") as HTMLElement;
		expect(within(section).getByText("Venue deposit")).toBeInTheDocument();
		expect(
			within(section).getByText("Ada Lovelace · 18 Apr 2026"),
		).toBeInTheDocument();
		expect(
			screen
				.getByRole("button", { name: /submit request/i })
				.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it("shows no department list to a member without a department", () => {
		renderPage();

		// Only the member's own list remains.
		expect(screen.getAllByRole("heading", { name: /requests$/ })).toHaveLength(
			1,
		);
	});

	it("opens a request to show everything the member submitted, with a masked IBAN", async () => {
		hookState.requests = [
			{
				id: "request-rejected",
				user_id: "user-123",
				amount: 64.2,
				date: "2026-04-18",
				description: "Workshop printing costs",
				department: "Legal & Finance",
				submission_type: "reimbursement",
				payment_iban: "DE89370400440532013000",
				payment_bic: "COBADEFFXXX",
				status: "rejected",
				approval_status: "not_approved",
				payment_status: "to_be_paid",
				rejection_reason: "Please attach an itemised invoice.",
				receipt_filename: "printing.pdf",
				receipt_view_url: "/api/reimbursements/request-rejected/receipt",
				receipt_download_url:
					"/api/reimbursements/request-rejected/receipt?download=1",
				created_at: "2026-04-18T09:00:00Z",
				updated_at: "2026-04-19T12:00:00Z",
			},
		];
		const user = userEvent.setup();
		renderPage();

		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		// Resolve the list before opening: the modal aria-hides the rest of the page.
		const requestsList = screen
			.getByRole("heading", { name: "Existing requests" })
			.closest("div") as HTMLElement;
		const trigger = screen.getByRole("button", {
			name: /view details for reimbursement request from 18 apr 2026/i,
		});
		// The label replaces the card content for screen readers, so it must
		// still announce the status and the rejection reason.
		expect(trigger).toHaveAccessibleName(
			/status: not approved\. reason: please attach an itemised invoice\.$/i,
		);
		await user.click(trigger);

		const dialog = await screen.findByRole("dialog", {
			name: "Reimbursement request",
		});
		const details = within(dialog);
		expect(details.getByText("Legal & Finance")).toBeInTheDocument();
		expect(details.getByText("Workshop printing costs")).toBeInTheDocument();
		expect(details.getByText("DE89 •••• •••• 3000")).toBeInTheDocument();
		expect(details.getByText("COBADEFFXXX")).toBeInTheDocument();
		expect(
			details.getByText("Please attach an itemised invoice."),
		).toBeInTheDocument();
		expect(details.getByText("printing.pdf")).toBeInTheDocument();
		expect(details.getByText("Not approved")).toBeInTheDocument();
		// The full IBAN must never be rendered to the member, in any format.
		for (const region of [dialog, requestsList]) {
			expect(region).not.toHaveTextContent("DE89370400440532013000");
			expect(region).not.toHaveTextContent("DE89 3704 0044 0532 0130 00");
		}

		await user.click(details.getByRole("button", { name: "View receipt" }));
		expect(openReceiptAsync).toHaveBeenCalledWith(
			expect.objectContaining({ id: "request-rejected" }),
		);
		await user.click(details.getByRole("button", { name: "Download receipt" }));
		expect(downloadReceiptAsync).toHaveBeenCalledWith(
			expect.objectContaining({ id: "request-rejected" }),
		);

		await user.keyboard("{Escape}");
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		// Keyboard users land back on the request they opened.
		await waitFor(() => expect(trigger).toHaveFocus());
	});

	it("shows Vivid requests as not requiring payment and reports receipt errors", async () => {
		hookState.requests = [
			{
				id: "request-vivid",
				user_id: "user-123",
				amount: 19.99,
				date: "2026-05-02",
				description: "Team offsite snacks",
				department: "Community",
				submission_type: "vivid_reimbursement",
				status: "requested",
				approval_status: "approved",
				payment_status: "not_required",
				receipt_filename: "snacks.png",
				receipt_view_url: "/api/reimbursements/request-vivid/receipt",
				receipt_download_url:
					"/api/reimbursements/request-vivid/receipt?download=1",
				created_at: "2026-05-02T09:00:00Z",
			},
		];
		openReceiptAsync.mockRejectedValue(new Error("Receipt not found"));
		const user = userEvent.setup();
		renderPage();

		const trigger = screen.getByRole("button", {
			name: /view details for vivid reimbursement request/i,
		});
		trigger.focus();
		await user.keyboard("{Enter}");

		const dialog = await screen.findByRole("dialog");
		const details = within(dialog);
		expect(details.getAllByText("No payment required")).not.toHaveLength(0);
		expect(details.queryByText("IBAN")).not.toBeInTheDocument();
		expect(details.queryByText("BIC")).not.toBeInTheDocument();

		await user.click(details.getByRole("button", { name: "View receipt" }));
		await waitFor(() =>
			expect(showToast).toHaveBeenCalledWith(
				"Could not open receipt: Receipt not found",
				"error",
			),
		);
	});

	it("uses local finance copy and a receipt-first upload without a redundant receipt heading", () => {
		renderPage();

		expect(
			screen.getByText(
				/submit reimbursements or vendor invoices to the legal and finance department/i,
			),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("heading", { name: /^receipt$/i }),
		).not.toBeInTheDocument();
		expect(screen.getByText(/drag & drop your receipt/i)).toBeVisible();
	});
});
