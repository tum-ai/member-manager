import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import {
	clearEcbExchangeRateCache,
	convertToEur,
	parseEcbCsvQuote,
	resolveEcbExchangeRate,
	resolveForeignCurrencyFields,
} from "../../src/lib/ecbExchangeRates.js";

afterEach(() => {
	clearEcbExchangeRateCache();
});

const SAMPLE_CSV = [
	"KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS",
	"EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-04-09,1.0800,A",
	"EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-04-10,1.0856,A",
	"EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-04-13,1.0900,A",
].join("\n");

describe("parseEcbCsvQuote", () => {
	test("picks the newest quote on or before the end date", () => {
		assert.deepEqual(parseEcbCsvQuote(SAMPLE_CSV, "USD", "2026-04-11"), {
			currency: "USD",
			rate: 1.0856,
			rateDate: "2026-04-10",
		});
	});

	test("falls back across a weekend to the previous published day", () => {
		// 2026-04-11 is a Saturday; the Friday quote on 2026-04-10 wins.
		assert.equal(
			parseEcbCsvQuote(SAMPLE_CSV, "USD", "2026-04-12")?.rateDate,
			"2026-04-10",
		);
	});

	test("returns null when no observation falls in the window", () => {
		assert.equal(parseEcbCsvQuote(SAMPLE_CSV, "USD", "2026-04-01"), null);
	});
});

describe("convertToEur", () => {
	test("divides by the ECB quote and rounds to cents", () => {
		assert.equal(convertToEur(120, 1.0856), 110.54);
	});
});

describe("resolveEcbExchangeRate", () => {
	test("returns a quote from the injected fetch", async () => {
		const result = await resolveEcbExchangeRate({
			currency: "USD",
			date: "2026-04-11",
			amount: 120,
			fetchImpl: async () => new Response(SAMPLE_CSV, { status: 200 }),
		});
		assert.deepEqual(result, {
			currency: "USD",
			available: true,
			rate: 1.0856,
			rateDate: "2026-04-10",
			suggestedEur: 110.54,
		});
	});

	test("caches a successful quote", async () => {
		let calls = 0;
		const fetchImpl: typeof fetch = async () => {
			calls += 1;
			return new Response(SAMPLE_CSV, { status: 200 });
		};
		await resolveEcbExchangeRate({
			currency: "USD",
			date: "2026-04-11",
			fetchImpl,
		});
		await resolveEcbExchangeRate({
			currency: "USD",
			date: "2026-04-11",
			amount: 120,
			fetchImpl,
		});
		assert.equal(calls, 1);
	});

	test("treats a 404 as a known miss and caches it", async () => {
		let calls = 0;
		const fetchImpl: typeof fetch = async () => {
			calls += 1;
			return new Response("not found", { status: 404 });
		};
		const first = await resolveEcbExchangeRate({
			currency: "XYZ",
			date: "2026-04-11",
			fetchImpl,
		});
		const second = await resolveEcbExchangeRate({
			currency: "XYZ",
			date: "2026-04-11",
			fetchImpl,
		});
		assert.equal(first.available, false);
		assert.equal(second.available, false);
		assert.equal(calls, 1);
	});

	test("does not cache a network failure", async () => {
		let calls = 0;
		const fetchImpl: typeof fetch = async () => {
			calls += 1;
			throw new Error("network down");
		};
		await resolveEcbExchangeRate({
			currency: "USD",
			date: "2026-04-11",
			fetchImpl,
		});
		await resolveEcbExchangeRate({
			currency: "USD",
			date: "2026-04-11",
			fetchImpl,
		});
		assert.equal(calls, 2);
	});
});

describe("resolveForeignCurrencyFields", () => {
	test("clears the columns for a euro request", async () => {
		assert.deepEqual(
			await resolveForeignCurrencyFields({
				receiptAmount: null,
				receiptCurrency: null,
				date: "2026-04-11",
			}),
			{
				receipt_amount: null,
				receipt_currency: null,
				fx_rate: null,
				fx_rate_date: null,
			},
		);
	});

	test("stores the server-resolved rate for a foreign receipt", async () => {
		assert.deepEqual(
			await resolveForeignCurrencyFields({
				receiptAmount: 120,
				receiptCurrency: "usd",
				date: "2026-04-11",
				fetchImpl: async () => new Response(SAMPLE_CSV, { status: 200 }),
			}),
			{
				receipt_amount: 120,
				receipt_currency: "USD",
				fx_rate: 1.0856,
				fx_rate_date: "2026-04-10",
			},
		);
	});

	test("keeps the receipt without a rate when no lookup is wanted", async () => {
		let lookups = 0;
		assert.deepEqual(
			await resolveForeignCurrencyFields({
				receiptAmount: 120,
				receiptCurrency: "USD",
				date: "2026-04-11",
				lookupRate: false,
				fetchImpl: async () => {
					lookups += 1;
					return new Response(SAMPLE_CSV, { status: 200 });
				},
			}),
			{
				receipt_amount: 120,
				receipt_currency: "USD",
				fx_rate: null,
				fx_rate_date: null,
			},
		);
		assert.equal(lookups, 0);
	});

	test("keeps the receipt amount when the rate lookup fails", async () => {
		assert.deepEqual(
			await resolveForeignCurrencyFields({
				receiptAmount: 120,
				receiptCurrency: "USD",
				date: "2026-04-11",
				fetchImpl: async () => {
					throw new Error("network down");
				},
			}),
			{
				receipt_amount: 120,
				receipt_currency: "USD",
				fx_rate: null,
				fx_rate_date: null,
			},
		);
	});
});
