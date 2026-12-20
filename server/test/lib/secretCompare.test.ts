import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { contentDisposition } from "../../src/lib/contentDisposition.js";
import {
	constantTimeEquals,
	matchesBearerSecret,
} from "../../src/lib/secretCompare.js";

describe("secret comparison", () => {
	test("constantTimeEquals compares values of different length", () => {
		assert.equal(constantTimeEquals("abc", "abc"), true);
		assert.equal(constantTimeEquals("abc", "abcd"), false);
		assert.equal(constantTimeEquals("", "a"), false);
	});

	test("matchesBearerSecret needs a configured secret and the exact header", () => {
		assert.equal(matchesBearerSecret("Bearer s3cret", "s3cret"), true);
		assert.equal(matchesBearerSecret("Bearer s3cret", " s3cret "), true);
		assert.equal(matchesBearerSecret("Bearer wrong", "s3cret"), false);
		assert.equal(matchesBearerSecret("s3cret", "s3cret"), false);
		assert.equal(matchesBearerSecret(undefined, "s3cret"), false);
		assert.equal(matchesBearerSecret("Bearer ", undefined), false);
		assert.equal(matchesBearerSecret("Bearer ", ""), false);
	});
});

describe("contentDisposition", () => {
	test("keeps a plain filename readable", () => {
		assert.equal(
			contentDisposition("attachment", "CV Max.pdf"),
			`attachment; filename="CV Max.pdf"`,
		);
		assert.equal(
			contentDisposition("attachment", "Lebenslauf Müller.pdf"),
			`attachment; filename="Lebenslauf M_ller.pdf"; filename*=UTF-8''Lebenslauf%20M%C3%BCller.pdf`,
		);
	});

	test("neutralises quotes, control characters and non-ASCII text", () => {
		const header = contentDisposition(
			"inline",
			'a"; filename="evil.html\r\nX-Injected: 1\u00fc.pdf',
		);
		assert.ok(!/[\r\n]/.test(header));
		const [, plain] = /filename="([^"]*)"/.exec(header) ?? [];
		assert.match(plain, /^[A-Za-z0-9._ -]+$/);
		assert.ok(header.includes("filename*=UTF-8''"));
	});

	test("falls back for empty names and leading dots", () => {
		assert.match(contentDisposition("inline", "   "), /filename="download"/);
		assert.match(
			contentDisposition("inline", "..hidden"),
			/filename="_hidden"/,
		);
	});
});
