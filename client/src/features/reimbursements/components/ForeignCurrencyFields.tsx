import { FileStack } from "lucide-react";
import type { ReactElement } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	getForeignCurrencyGuide,
	usesEcbSuggestion,
} from "@/features/reimbursements/reimbursementSubmitUtils";
import type { ReimbursementSubmissionType } from "@/features/reimbursements/reimbursementTypes";

interface ForeignCurrencyFieldsProps {
	submissionType: ReimbursementSubmissionType;
	currency: string;
	amountEur: string;
	error?: string;
	/** ECB rate note for an invoice; null while there is none to show. */
	fxHint: string | null;
	isFetchingFx: boolean;
	onAmountEurChange: (value: string) => void;
}

/**
 * The euro amount of a request whose receipt is in another currency, shown
 * only then. It sits in a tinted panel so the deviation from the usual euro
 * request is obvious, and tells the member what to enter for their type.
 */
export function ForeignCurrencyFields({
	submissionType,
	currency,
	amountEur,
	error,
	fxHint,
	isFetchingFx,
	onAmountEurChange,
}: ForeignCurrencyFieldsProps): ReactElement {
	const guide = getForeignCurrencyGuide(submissionType);
	const isInvoice = usesEcbSuggestion(submissionType);
	const helpText = isInvoice
		? isFetchingFx
			? "Looking up the ECB rate…"
			: (fxHint ?? guide.help)
		: guide.help;
	const needsTransactionProof = submissionType === "reimbursement";

	return (
		<div
			className="col-span-full flex flex-col gap-3 rounded-lg border border-brand/30 bg-brand/5 p-4"
			data-testid="foreign-currency-fields"
		>
			<div className="flex min-w-0 flex-col gap-1.5">
				<Label htmlFor="reimbursement-amount-eur">
					{guide.eurLabel}{" "}
					<span className="font-normal text-muted-foreground">
						(receipt in {currency})
					</span>
				</Label>
				<Input
					id="reimbursement-amount-eur"
					type="number"
					value={amountEur}
					onChange={(event) => onAmountEurChange(event.target.value)}
					aria-invalid={Boolean(error)}
					aria-describedby="reimbursement-amount-eur-help"
					min="0"
					step="0.01"
					required
					className="bg-background sm:max-w-xs"
				/>
				{error && <p className="text-xs text-destructive">{error}</p>}
				<p
					id="reimbursement-amount-eur-help"
					className="text-xs text-muted-foreground"
				>
					{helpText}
				</p>
			</div>
			{needsTransactionProof && (
				<Alert>
					<FileStack aria-hidden="true" />
					<AlertTitle>One merged document</AlertTitle>
					<AlertDescription>
						Because the receipt is in {currency}, we also need proof of what was
						charged: a screenshot of the transaction from your banking app,
						showing only this payment. Merge it with the invoice into a single
						PDF, then upload that file above.
					</AlertDescription>
				</Alert>
			)}
		</div>
	);
}
