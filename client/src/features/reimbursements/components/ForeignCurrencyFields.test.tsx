import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ReimbursementSubmissionType } from "@/features/reimbursements/reimbursementTypes";
import { ForeignCurrencyFields } from "./ForeignCurrencyFields";

function renderFields(
	submissionType: ReimbursementSubmissionType,
	props: Partial<Parameters<typeof ForeignCurrencyFields>[0]> = {},
) {
	const onAmountEurChange = vi.fn();
	render(
		<ForeignCurrencyFields
			submissionType={submissionType}
			currency="USD"
			amountEur=""
			fxHint={null}
			isFetchingFx={false}
			onAmountEurChange={onAmountEurChange}
			{...props}
		/>,
	);
	return { onAmountEurChange };
}

describe("ForeignCurrencyFields", () => {
	it("asks a reimbursement for the charged amount and the merged document", () => {
		renderFields("reimbursement");

		expect(screen.getByLabelText(/amount charged in eur/i)).toBeVisible();
		expect(screen.getByText(/bank actually charged/i)).toBeVisible();
		expect(screen.getByText(/one merged document/i)).toBeVisible();
		expect(screen.getByText(/merge it with the invoice/i)).toBeVisible();
	});

	it("points a Vivid expense to the Vivid app without the merge notice", () => {
		renderFields("vivid_reimbursement");

		expect(screen.getByLabelText(/amount charged in eur/i)).toBeVisible();
		expect(screen.getByText(/vivid app shows/i)).toBeVisible();
		expect(screen.queryByText(/merge it with the invoice/i)).toBeNull();
	});

	it("shows the ECB note for an invoice, and no merge notice", () => {
		renderFields("invoice", {
			fxHint: "ECB rate on 2026-04-10: 1 EUR = 1.0856 USD.",
		});

		expect(screen.getByLabelText(/^amount in eur/i)).toBeVisible();
		expect(screen.getByText(/1 EUR = 1.0856 USD/)).toBeVisible();
		expect(screen.queryByText(/merge it with the invoice/i)).toBeNull();
	});

	it("says the rate is being looked up for an invoice", () => {
		renderFields("invoice", { isFetchingFx: true });

		expect(screen.getByText(/looking up the ecb rate/i)).toBeVisible();
	});

	it("reports edits and shows its error", async () => {
		const user = userEvent.setup();
		const { onAmountEurChange } = renderFields("reimbursement", {
			error: "Enter the amount in EUR.",
		});

		expect(screen.getByText("Enter the amount in EUR.")).toBeVisible();
		expect(screen.getByLabelText(/amount charged in eur/i)).toBeInvalid();
		await user.type(screen.getByLabelText(/amount charged in eur/i), "9");
		expect(onAmountEurChange).toHaveBeenCalledWith("9");
	});
});
