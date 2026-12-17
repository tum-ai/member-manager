import {
	addLogoToDocument,
	addSignatureBlock,
	type BoardMember,
	createPdfDocument,
	formatGermanDate,
	getTodayGermanDate,
	PDF_COLORS,
} from "@/lib/pdfUtils";
import type { EngagementSchema } from "@/lib/schemas";
import type { Member } from "@/types";

export interface EngagementCertificateOptions {
	president?: BoardMember;
	vicePresident?: BoardMember;
}

function formatMonthYear(dateStr: string): string {
	const date = new Date(dateStr);
	if (Number.isNaN(date.getTime())) {
		if (import.meta.env.DEV) {
			console.warn(`Invalid date string encountered: ${dateStr}`);
		}
		return "Invalid Date";
	}
	return date.toLocaleDateString("de-DE", {
		year: "numeric",
		month: "2-digit",
	});
}

function getEngagementRoleLabels(engagement: EngagementSchema): string[] {
	const roles: string[] = [];

	if (engagement.isTeamLead) {
		roles.push("Team Lead");
	}

	const specialRole = engagement.specialRole?.trim();
	if (specialRole) {
		roles.push(specialRole);
	}

	return roles;
}

export async function generateEngagementCertificatePdf(
	member: Member,
	engagements: EngagementSchema[],
	options: EngagementCertificateOptions = {},
): Promise<Blob> {
	const { doc, pageWidth, pageHeight, margin, maxWidth } = createPdfDocument();
	const maxY = pageHeight - margin;

	const fullName = `${member.given_name} ${member.surname}`;
	const birthDate = formatGermanDate(member.date_of_birth);
	const today = getTodayGermanDate();

	let y = 10;

	await addLogoToDocument(doc, pageWidth, y);

	y = 50;
	doc.setFont("helvetica", "bold");
	doc.setFontSize(22);
	doc.setTextColor(
		PDF_COLORS.primary[0],
		PDF_COLORS.primary[1],
		PDF_COLORS.primary[2],
	);
	doc.text("CERTIFICATE", pageWidth / 2, y, { align: "center" });

	y = 70;
	doc.setFont("helvetica", "normal");
	doc.setFontSize(12);
	doc.setTextColor(PDF_COLORS.text[0], PDF_COLORS.text[1], PDF_COLORS.text[2]);
	doc.setLineHeightFactor(1.5);

	const intro =
		birthDate === "Not provided"
			? `We hereby acknowledge that ${fullName} participated in and contributed to the TUM.ai student initiative during the following periods.`
			: `We hereby acknowledge that ${fullName}, born on ${birthDate}, participated in and contributed to the TUM.ai student initiative during the following periods.`;
	const wrappedIntro = doc.splitTextToSize(intro.trim(), maxWidth);
	doc.text(wrappedIntro, margin, y);
	y += wrappedIntro.length * 7 + 10;

	// Period, department and hours form one header row per engagement; the
	// tasks follow underneath at the full text width, so long descriptions
	// stay readable instead of wrapping in a narrow fourth column.
	const col1Width = 40;
	const col3Width = 25;
	const col2Width = maxWidth - col1Width - col3Width - 10;

	const colX1 = margin;
	const colX2 = colX1 + col1Width + 5;
	const colX3 = colX2 + col2Width + 5;

	const bullet = "•";
	const bulletOffset = 5;
	const taskX = margin + bulletOffset;
	const taskWidth = maxWidth - bulletOffset;
	const lineHeight = 6;

	const setTextColor = (color: readonly number[]) =>
		doc.setTextColor(color[0], color[1], color[2]);

	const printTableHeader = () => {
		doc.setFont("helvetica", "bold");
		doc.text("Time Period", colX1, y);
		doc.text("Department", colX2, y);
		doc.text("Hours", colX3, y);
		y += 8;
		doc.setFont("helvetica", "normal");
	};

	const printEngagementRow = (
		periodLines: string[],
		deptLines: string[],
		hoursLines: string[],
	) => {
		const rowLines = Math.max(
			periodLines.length,
			deptLines.length,
			hoursLines.length,
		);
		setTextColor(PDF_COLORS.text);
		doc.setFont("helvetica", "bold");
		for (let i = 0; i < rowLines; i++) {
			if (periodLines[i]) doc.text(periodLines[i], colX1, y);
			if (deptLines[i]) doc.text(deptLines[i], colX2, y);
			if (hoursLines[i]) doc.text(hoursLines[i], colX3, y);
			y += lineHeight;
		}
		doc.setFont("helvetica", "normal");
		y += 1;
	};

	// Set while an engagement's tasks are printed, so a page break inside
	// them repeats that engagement's row marked as continued.
	let printContinuationRow: (() => void) | null = null;

	const ensureSpace = (needed: number) => {
		if (y + needed > maxY) {
			doc.addPage();
			y = margin;
			printTableHeader();
			printContinuationRow?.();
		}
	};

	printTableHeader();

	for (const engagement of engagements) {
		const start = formatMonthYear(engagement.startDate);
		const end = engagement.isStillActive
			? "Present"
			: formatMonthYear(engagement.endDate || "");

		const period = `${start} - ${end}`;
		const roleLabels = getEngagementRoleLabels(engagement);
		const deptText = `${engagement.department}${
			roleLabels.length > 0 ? ` (${roleLabels.join(", ")})` : ""
		}`;
		const hoursText = engagement.weeklyHours
			? `${engagement.weeklyHours} h/w`
			: "";

		const wrappedPeriod: string[] = doc.splitTextToSize(period, col1Width);
		const wrappedDept: string[] = doc.splitTextToSize(deptText, col2Width);
		const wrappedHours: string[] = hoursText
			? doc.splitTextToSize(hoursText, col3Width)
			: [];
		const headerLines = Math.max(
			wrappedPeriod.length,
			wrappedDept.length,
			wrappedHours.length,
		);

		const tasks = engagement.tasksDescription
			.split("\n")
			.map((t) => t.trim())
			.filter(Boolean)
			.map((task) => doc.splitTextToSize(task, taskWidth) as string[]);

		// Keep the engagement row together with the first line of its first
		// task; longer tasks continue line by line on the next page.
		ensureSpace(
			(headerLines + Math.min(tasks[0]?.length ?? 0, 1)) * lineHeight + 1,
		);
		printEngagementRow(wrappedPeriod, wrappedDept, wrappedHours);

		const wrappedContinuedDept: string[] = doc.splitTextToSize(
			`${deptText} (continued)`,
			col2Width,
		);
		printContinuationRow = () =>
			printEngagementRow(wrappedPeriod, wrappedContinuedDept, wrappedHours);

		for (const taskLines of tasks) {
			for (let i = 0; i < taskLines.length; i++) {
				ensureSpace(lineHeight);
				if (i === 0) {
					setTextColor(PDF_COLORS.primary);
					doc.text(bullet, margin, y);
					setTextColor(PDF_COLORS.text);
				}
				doc.text(taskLines[i], taskX, y);
				y += lineHeight;
			}
		}

		printContinuationRow = null;
		y += 6;
	}

	let pronoun = "their";
	if (member.salutation === "Mr.") pronoun = "his";
	else if (member.salutation === "Ms.") pronoun = "her";

	const valueText = `For the active and continuous contribution to TUM.ai, a high level of responsibility, personal commitment, team-spirit and curiosity are indispensable.\n\nWe thank ${fullName} for ${pronoun} commitment and enriching contribution to TUM.ai.`;
	const wrappedValue = doc.splitTextToSize(valueText.trim(), maxWidth);
	const valueHeight = wrappedValue.length * 7 + 10;
	const signatureHeight = 30;

	// Keep the closing text and the signatures together, so the board's
	// names never end up alone on the last page.
	if (y + valueHeight + signatureHeight > maxY) {
		doc.addPage();
		y = margin;
	}

	doc.text(wrappedValue, margin, y);
	y += valueHeight;

	doc.setFontSize(11);
	doc.setFont("helvetica", "normal");

	addSignatureBlock(doc, y, margin, pageWidth, {
		president: options.president,
		vicePresident: options.vicePresident,
		date: today,
	});

	y += 25;

	if (y + 40 > maxY) {
		doc.addPage();
		y = margin;
	}

	doc.setFont("helvetica", "bold");
	doc.setFontSize(10);
	doc.text("About TUM.ai", margin, y);
	y += 8;
	doc.setFont("helvetica", "normal");
	doc.setFontSize(8);
	const aboutText = `TUM.ai is a non-profit student initiative around Artificial Intelligence (AI) based at the Technical University of Munich (TUM).\n\nShaping and empowering the AI ecosystem, TUM.ai runs projects focused on real-world problems, organizes its signature hackathon, hosts events and workshops, and supports funding AI startups.\n\nEach member shapes their TUM.ai journey by joining one of the departments to contribute to our growth, launching new initiatives, and participating in hands-on offerings.`;
	const wrappedAbout = doc.splitTextToSize(aboutText.trim(), maxWidth);
	doc.text(wrappedAbout, margin, y);
	y += wrappedAbout.length * 7 + 15;

	return doc.output("blob");
}
