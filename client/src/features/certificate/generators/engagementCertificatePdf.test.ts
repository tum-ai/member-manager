import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_BOARD_MEMBERS } from "@/lib/pdfUtils";
import type { EngagementSchema } from "@/lib/schemas";
import type { Member } from "@/types";
import { generateEngagementCertificatePdf } from "./engagementCertificatePdf";

type MockDoc = {
	text: ReturnType<typeof vi.fn>;
	splitTextToSize: ReturnType<typeof vi.fn>;
	addPage: ReturnType<typeof vi.fn>;
	output: ReturnType<typeof vi.fn>;
};

const { jsPDFMock, lastInstance } = vi.hoisted(() => {
	const ref: { current: MockDoc | null } = { current: null };
	const mock = vi.fn(function jsPDF() {
		const instance = {
			setFont: vi.fn(),
			setFontSize: vi.fn(),
			setTextColor: vi.fn(),
			setLineHeightFactor: vi.fn(),
			text: vi.fn(),
			// "MULTILINE:<n>" stands in for a task that wraps into n lines.
			splitTextToSize: vi.fn((text: string) => {
				const match = /^MULTILINE:(\d+)$/.exec(text);
				return match
					? Array.from({ length: Number(match[1]) }, (_, i) => `line ${i}`)
					: [text];
			}),
			addImage: vi.fn(),
			addPage: vi.fn(),
			output: vi.fn(() => new Blob(["pdf"], { type: "application/pdf" })),
			internal: {
				pageSize: { getWidth: () => 210, getHeight: () => 297 },
			},
		};
		ref.current = instance;
		return instance;
	});
	return { jsPDFMock: mock, lastInstance: ref };
});

vi.mock("jspdf", () => ({ jsPDF: jsPDFMock }));

const { addLogoToDocument } = vi.hoisted(() => ({
	addLogoToDocument: vi.fn((..._args: unknown[]) => Promise.resolve()),
}));

vi.mock("@/lib/pdfUtils", async (importActual) => {
	const actual = await importActual<typeof import("@/lib/pdfUtils")>();
	return {
		...actual,
		addLogoToDocument,
		loadImageAsBase64: vi.fn(() => Promise.resolve("data:image/png;base64,x")),
	};
});

const member: Member = {
	active: true,
	salutation: "Mr.",
	title: "",
	surname: "Lovelace",
	given_name: "Ada",
	email: "ada@example.com",
	date_of_birth: "1990-01-01",
	street: "Main",
	number: "1",
	postal_code: "80333",
	city: "Munich",
	country: "Germany",
	user_id: "user-1",
};

function makeEngagement(
	overrides: Partial<EngagementSchema> = {},
): EngagementSchema {
	return {
		id: "e1",
		startDate: "2024-01-01",
		endDate: "2024-06-30",
		isStillActive: false,
		weeklyHours: "10",
		department: "Software Development",
		isTeamLead: false,
		specialRole: "",
		tasksDescription: "Built tooling",
		...overrides,
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	lastInstance.current = null;
});

describe("generateEngagementCertificatePdf", () => {
	it("returns a PDF Blob and loads the logo", async () => {
		const blob = await generateEngagementCertificatePdf(member, [
			makeEngagement(),
		]);

		expect(blob).toBeInstanceOf(Blob);
		expect(blob.type).toBe("application/pdf");
		expect(addLogoToDocument).toHaveBeenCalledTimes(1);
	});

	it("handles an empty engagements array", async () => {
		const blob = await generateEngagementCertificatePdf(member, []);
		expect(blob).toBeInstanceOf(Blob);
	});

	it("renders role labels for team leads and special roles", async () => {
		await generateEngagementCertificatePdf(member, [
			makeEngagement({ isTeamLead: true, specialRole: "Vice-President" }),
		]);

		const doc = lastInstance.current;
		expect(doc).not.toBeNull();
		const splitArgs = vi
			.mocked(doc?.splitTextToSize ?? vi.fn())
			.mock.calls.map((call) => call[0]);
		expect(
			splitArgs.some(
				(arg) =>
					typeof arg === "string" &&
					arg.includes("Team Lead") &&
					arg.includes("Vice-President"),
			),
		).toBe(true);
	});

	it("omits role labels when neither team lead nor special role is set", async () => {
		await generateEngagementCertificatePdf(member, [
			makeEngagement({ isTeamLead: false, specialRole: "" }),
		]);

		const doc = lastInstance.current;
		const splitArgs = vi
			.mocked(doc?.splitTextToSize ?? vi.fn())
			.mock.calls.map((call) => call[0]);
		expect(
			splitArgs.some(
				(arg) =>
					typeof arg === "string" &&
					arg.includes("Software Development") &&
					!arg.includes("("),
			),
		).toBe(true);
	});

	it("renders 'Present' for still-active engagements", async () => {
		await generateEngagementCertificatePdf(member, [
			makeEngagement({ isStillActive: true, endDate: "" }),
		]);

		const doc = lastInstance.current;
		const splitArgs = vi
			.mocked(doc?.splitTextToSize ?? vi.fn())
			.mock.calls.map((call) => call[0]);
		expect(
			splitArgs.some(
				(arg) => typeof arg === "string" && arg.includes("Present"),
			),
		).toBe(true);
	});

	it("paginates when there are many engagements", async () => {
		// splitTextToSize returns one line per call; ~40 rows overflow one page.
		const many = Array.from({ length: 40 }, (_, i) =>
			makeEngagement({ id: `e${i}`, tasksDescription: `Task ${i}` }),
		);

		const blob = await generateEngagementCertificatePdf(member, many);

		expect(blob).toBeInstanceOf(Blob);
		expect(lastInstance.current?.addPage).toHaveBeenCalled();
	});

	it("prints tasks as full-width bullets under a three-column header", async () => {
		await generateEngagementCertificatePdf(member, [
			makeEngagement({ tasksDescription: "Built tooling\nMentored members" }),
		]);

		const doc = lastInstance.current;
		const textCalls = vi.mocked(doc?.text ?? vi.fn()).mock.calls;
		const textArgs = textCalls.map((call) => call[0]);
		expect(textArgs).toContain("Time Period");
		expect(textArgs).toContain("Department");
		expect(textArgs).toContain("Hours");
		expect(textArgs).not.toContain("Tasks");

		// A4 is 210 mm wide with 20 mm margins: 170 mm of text width, minus the
		// 5 mm bullet indent.
		const splitCalls = vi.mocked(doc?.splitTextToSize ?? vi.fn()).mock.calls;
		expect(splitCalls).toContainEqual(["Built tooling", 165]);
		expect(splitCalls).toContainEqual(["Mentored members", 165]);

		const bulletXs = textCalls
			.filter((call) => call[0] === "•")
			.map((call) => call[1]);
		expect(bulletXs).toEqual([20, 20]);
		expect(textCalls).toContainEqual(["Built tooling", 25, expect.any(Number)]);
	});

	it("moves the closing text to a new page together with the signatures", async () => {
		// One engagement whose tasks end where the closing text would still fit
		// on page one but the signatures below it would not.
		const tasks = Array.from({ length: 23 }, (_, i) => `Task ${i}`).join("\n");
		await generateEngagementCertificatePdf(member, [
			makeEngagement({ tasksDescription: tasks }),
		]);

		const doc = lastInstance.current;
		const addPage = vi.mocked(doc?.addPage ?? vi.fn());
		const text = vi.mocked(doc?.text ?? vi.fn());
		expect(addPage).toHaveBeenCalledTimes(1);

		const callOrderOf = (predicate: (arg: unknown) => boolean) => {
			const index = text.mock.calls.findIndex((call) => predicate(call[0]));
			return text.mock.invocationCallOrder[index];
		};
		const closingOrder = callOrderOf(
			(arg) =>
				Array.isArray(arg) &&
				String(arg[0]).startsWith("For the active and continuous"),
		);
		const signatureOrder = callOrderOf(
			(arg) => arg === DEFAULT_BOARD_MEMBERS.president.name,
		);
		const pageBreakOrder = addPage.mock.invocationCallOrder[0];

		expect(pageBreakOrder).toBeLessThan(closingOrder);
		expect(closingOrder).toBeLessThan(signatureOrder);
	});

	it("starts a long first task on the first page instead of skipping it", async () => {
		await generateEngagementCertificatePdf(member, [
			makeEngagement({ tasksDescription: "MULTILINE:40" }),
		]);

		const doc = lastInstance.current;
		const text = vi.mocked(doc?.text ?? vi.fn());
		const addPage = vi.mocked(doc?.addPage ?? vi.fn());
		const firstLineIndex = text.mock.calls.findIndex(
			(call) => call[0] === "line 0",
		);

		expect(addPage).toHaveBeenCalled();
		expect(text.mock.invocationCallOrder[firstLineIndex]).toBeLessThan(
			addPage.mock.invocationCallOrder[0],
		);
	});

	it("repeats the engagement row as continued when its tasks span pages", async () => {
		const tasks = Array.from({ length: 40 }, (_, i) => `Task ${i}`).join("\n");
		await generateEngagementCertificatePdf(member, [
			makeEngagement({ tasksDescription: tasks }),
			makeEngagement({ id: "e2", department: "Marketing" }),
		]);

		const doc = lastInstance.current;
		const text = vi.mocked(doc?.text ?? vi.fn());
		const addPage = vi.mocked(doc?.addPage ?? vi.fn());
		const textArgs = text.mock.calls.map((call) => call[0]);

		expect(textArgs).toContain("Software Development (continued)");
		expect(textArgs).not.toContain("Marketing (continued)");

		const continuedIndex = textArgs.indexOf("Software Development (continued)");
		const firstSpilledTask = textArgs.findIndex(
			(arg, index) =>
				index > continuedIndex &&
				typeof arg === "string" &&
				arg.startsWith("Task "),
		);
		expect(addPage.mock.invocationCallOrder[0]).toBeLessThan(
			text.mock.invocationCallOrder[continuedIndex],
		);
		expect(firstSpilledTask).toBeGreaterThan(continuedIndex);
	});

	it("uses custom board members in the signature block", async () => {
		await generateEngagementCertificatePdf(member, [makeEngagement()], {
			president: { name: "Custom President", title: "President" },
			vicePresident: { name: "Custom VP", title: "Vice President" },
		});

		const doc = lastInstance.current;
		const textArgs = vi
			.mocked(doc?.text ?? vi.fn())
			.mock.calls.map((call) => call[0]);
		expect(textArgs).toContain("Custom President");
		expect(textArgs).toContain("Custom VP");
	});
});
