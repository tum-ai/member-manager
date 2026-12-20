import { fetchWithTimeout } from "./fetchWithTimeout.js";

const ECB_DATA_API_BASE = "https://data-api.ecb.europa.eu/service/data/EXR";
/** How far before the expense date to search for a published ECB rate. */
export const ECB_RATE_LOOKBACK_DAYS = 14;

export interface EcbExchangeRateQuote {
	/** ISO 4217 code of the foreign currency. */
	currency: string;
	/** Units of `currency` per 1 EUR. */
	rate: number;
	/** Publication date of the rate (YYYY-MM-DD). */
	rateDate: string;
}

export interface ResolveEcbExchangeRateInput {
	currency: string;
	/** Expense date (YYYY-MM-DD). */
	date: string;
	/** Optional receipt amount; used only to compute `suggestedEur`. */
	amount?: number | null;
	fetchImpl?: typeof fetch;
}

export interface ResolveEcbExchangeRateResult {
	currency: string;
	available: boolean;
	rate: number | null;
	rateDate: string | null;
	suggestedEur: number | null;
}

type CacheEntry =
	| { kind: "quote"; quote: EcbExchangeRateQuote }
	| { kind: "miss" };

const rateCache = new Map<string, CacheEntry>();

export function clearEcbExchangeRateCache(): void {
	rateCache.clear();
}

export function isIsoCurrencyCode(value: string): boolean {
	return /^[A-Z]{3}$/u.test(value);
}

function cacheKey(currency: string, date: string): string {
	return `${currency}:${date}`;
}

function shiftDate(date: string, dayDelta: number): string {
	const value = new Date(`${date}T00:00:00Z`);
	value.setUTCDate(value.getUTCDate() + dayDelta);
	return value.toISOString().slice(0, 10);
}

function roundCurrency(value: number): number {
	return Math.round(value * 100) / 100;
}

/**
 * Converts a foreign receipt amount to euros using an ECB quote
 * (`units of currency per 1 EUR`).
 */
export function convertToEur(amount: number, rate: number): number {
	return roundCurrency(amount / rate);
}

/**
 * Parses an ECB CSV payload (`format=csvdata`) and returns the newest quote on
 * or before `endDate`. Returns null when the series has no usable observation.
 */
export function parseEcbCsvQuote(
	csv: string,
	currency: string,
	endDate: string,
): EcbExchangeRateQuote | null {
	const lines = csv
		.split(/\r?\n/u)
		.map((line) => line.trim())
		.filter(Boolean);
	if (lines.length < 2) {
		return null;
	}

	const header = lines[0].split(",");
	const timeIndex = header.indexOf("TIME_PERIOD");
	const valueIndex = header.indexOf("OBS_VALUE");
	if (timeIndex < 0 || valueIndex < 0) {
		return null;
	}

	let best: EcbExchangeRateQuote | null = null;
	for (const line of lines.slice(1)) {
		const columns = line.split(",");
		const timePeriod = columns[timeIndex]?.trim();
		const rawValue = columns[valueIndex]?.trim();
		if (!timePeriod || !/^\d{4}-\d{2}-\d{2}$/u.test(timePeriod)) {
			continue;
		}
		if (timePeriod > endDate) {
			continue;
		}
		const rate = Number.parseFloat(rawValue ?? "");
		if (!Number.isFinite(rate) || rate <= 0) {
			continue;
		}
		if (!best || timePeriod > best.rateDate) {
			best = { currency, rate, rateDate: timePeriod };
		}
	}
	return best;
}

async function fetchEcbQuote({
	currency,
	date,
	fetchImpl,
}: {
	currency: string;
	date: string;
	fetchImpl?: typeof fetch;
}): Promise<EcbExchangeRateQuote | null> {
	const startPeriod = shiftDate(date, -ECB_RATE_LOOKBACK_DAYS);
	const url = new URL(`${ECB_DATA_API_BASE}/D.${currency}.EUR.SP00.A`);
	url.searchParams.set("startPeriod", startPeriod);
	url.searchParams.set("endPeriod", date);
	url.searchParams.set("format", "csvdata");

	// Production goes through fetchWithTimeout; tests inject fetchImpl and
	// skip the timeout wrapper so they stay synchronous with the mock.
	const response = fetchImpl
		? await fetchImpl(url.toString(), { headers: { Accept: "text/csv" } })
		: await fetchWithTimeout(url.toString(), {
				headers: { Accept: "text/csv" },
			});

	if (response.status === 404) {
		return null;
	}
	if (!response.ok) {
		throw new Error(
			`ECB exchange-rate request failed with status ${response.status}`,
		);
	}
	return parseEcbCsvQuote(await response.text(), currency, date);
}

/**
 * Looks up the ECB reference rate for `currency` on or before `date`.
 * Successful quotes and known misses (no series / empty window) are cached;
 * network failures are not, so a later retry can succeed.
 */
export async function resolveEcbExchangeRate(
	input: ResolveEcbExchangeRateInput,
): Promise<ResolveEcbExchangeRateResult> {
	const currency = input.currency.trim().toUpperCase();
	const date = input.date.trim();
	const empty: ResolveEcbExchangeRateResult = {
		currency,
		available: false,
		rate: null,
		rateDate: null,
		suggestedEur: null,
	};

	if (!isIsoCurrencyCode(currency) || currency === "EUR") {
		return empty;
	}
	if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) {
		return empty;
	}

	const key = cacheKey(currency, date);
	const cached = rateCache.get(key);
	if (cached?.kind === "miss") {
		return empty;
	}
	if (cached?.kind === "quote") {
		const suggestedEur =
			input.amount !== null &&
			input.amount !== undefined &&
			Number.isFinite(input.amount) &&
			input.amount > 0
				? convertToEur(input.amount, cached.quote.rate)
				: null;
		return {
			currency,
			available: true,
			rate: cached.quote.rate,
			rateDate: cached.quote.rateDate,
			suggestedEur,
		};
	}

	try {
		const quote = await fetchEcbQuote({
			currency,
			date,
			fetchImpl: input.fetchImpl,
		});
		if (!quote) {
			rateCache.set(key, { kind: "miss" });
			return empty;
		}
		rateCache.set(key, { kind: "quote", quote });
		const suggestedEur =
			input.amount !== null &&
			input.amount !== undefined &&
			Number.isFinite(input.amount) &&
			input.amount > 0
				? convertToEur(input.amount, quote.rate)
				: null;
		return {
			currency,
			available: true,
			rate: quote.rate,
			rateDate: quote.rateDate,
			suggestedEur,
		};
	} catch {
		// Network / upstream failures stay uncached so a retry can succeed.
		return empty;
	}
}

export interface ForeignCurrencyFields {
	receipt_amount: number | null;
	receipt_currency: string | null;
	fx_rate: number | null;
	fx_rate_date: string | null;
}

/**
 * Resolves the receipt-currency columns for a create/resubmit. Looks the ECB
 * rate up on the server; never trusts a client-supplied rate. A failed lookup
 * still stores the receipt amount and currency with a null rate.
 *
 * Pass `lookupRate: false` when the euro amount is not derived from an ECB
 * rate (reimbursements and Vivid expenses take the amount actually charged):
 * the receipt amount and currency are kept, and no rate is stored, so the
 * review never shows an "ECB suggested" note that was not offered.
 */
export async function resolveForeignCurrencyFields({
	receiptAmount,
	receiptCurrency,
	date,
	lookupRate = true,
	fetchImpl,
}: {
	receiptAmount?: number | null;
	receiptCurrency?: string | null;
	date: string;
	lookupRate?: boolean;
	fetchImpl?: typeof fetch;
}): Promise<ForeignCurrencyFields> {
	const currency = receiptCurrency?.trim().toUpperCase() || null;
	if (!currency || currency === "EUR") {
		return {
			receipt_amount: null,
			receipt_currency: null,
			fx_rate: null,
			fx_rate_date: null,
		};
	}

	const amount =
		typeof receiptAmount === "number" &&
		Number.isFinite(receiptAmount) &&
		receiptAmount > 0
			? receiptAmount
			: null;
	if (!amount || !isIsoCurrencyCode(currency)) {
		return {
			receipt_amount: null,
			receipt_currency: null,
			fx_rate: null,
			fx_rate_date: null,
		};
	}

	if (!lookupRate) {
		return {
			receipt_amount: amount,
			receipt_currency: currency,
			fx_rate: null,
			fx_rate_date: null,
		};
	}

	const quote = await resolveEcbExchangeRate({
		currency,
		date,
		amount,
		fetchImpl,
	});

	return {
		receipt_amount: amount,
		receipt_currency: currency,
		fx_rate: quote.rate,
		fx_rate_date: quote.rateDate,
	};
}
