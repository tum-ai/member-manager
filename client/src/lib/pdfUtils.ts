import { jsPDF } from "jspdf";

export const PDF_COLORS = {
	primary: [60, 0, 180] as const,
	text: [40, 40, 40] as const,
} as const;

export const LOGO_PATH = "/img/logo_black.png";

const imageCache = new Map<string, string>();

export interface BoardMember {
	name: string;
	title: string;
}

export const DEFAULT_BOARD_MEMBERS = {
	president: { name: "Julius Riel", title: "TUM.ai President" },
	vicePresident: {
		name: "Elena Rostomashvili",
		title: "TUM.ai Vice President",
	},
} as const;

export function loadImageAsBase64(src: string): Promise<string> {
	const cached = imageCache.get(src);
	if (cached) {
		return Promise.resolve(cached);
	}

	return new Promise((resolve, reject) => {
		const img = new Image();
		img.crossOrigin = "anonymous";
		img.onload = () => {
			const canvas = document.createElement("canvas");
			const ctx = canvas.getContext("2d");
			if (ctx) {
				canvas.width = img.width;
				canvas.height = img.height;
				ctx.drawImage(img, 0, 0);
				const base64 = canvas.toDataURL("image/png");
				imageCache.set(src, base64);
				resolve(base64);
			} else {
				reject(new Error("Could not get canvas context"));
			}
		};
		img.onerror = () => reject(new Error(`Failed to load image: ${src}`));
		img.src = src;
	});
}

export function formatGermanDate(dateString?: string | null): string {
	const normalizedDate = dateString?.trim();
	if (!normalizedDate) {
		return "Not provided";
	}

	const date = new Date(normalizedDate);
	if (Number.isNaN(date.getTime())) {
		return "Not provided";
	}
	return date.toLocaleDateString("de-DE", {
		year: "numeric",
		month: "long",
		day: "numeric",
	});
}

export function getTodayGermanDate(): string {
	return new Date().toLocaleDateString("de-DE", {
		year: "numeric",
		month: "long",
		day: "numeric",
	});
}

function isMobileDevice(): boolean {
	if (typeof navigator === "undefined") return false;
	const ua = navigator.userAgent;
	// iPadOS 13+ reports as "Macintosh", so also treat touch-capable Macs as mobile.
	return (
		/iPad|iPhone|iPod|Android/i.test(ua) ||
		(/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
	);
}

export function downloadPdfBlob(blob: Blob, filename: string): void {
	const url = URL.createObjectURL(blob);

	// Mobile browsers (notably iOS Safari) ignore the anchor `download`
	// attribute for blob URLs: clicking navigates the current tab to the blob
	// and, once we revoke it, leaves a blank page. Open the PDF in a new tab so
	// the user can view, save, or share it instead.
	if (isMobileDevice()) {
		const opened = window.open(url, "_blank");
		if (!opened) {
			// Popup blocked — fall back to navigating via an anchor.
			const link = document.createElement("a");
			link.href = url;
			link.target = "_blank";
			link.rel = "noopener";
			document.body.appendChild(link);
			link.click();
			document.body.removeChild(link);
		}
		// Revoke late: the new tab still needs to read the blob.
		setTimeout(() => URL.revokeObjectURL(url), 60_000);
		return;
	}

	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
	// Defer revocation so the browser can start the download first.
	setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export interface PdfDocumentOptions {
	orientation?: "p" | "l";
	margin?: number;
}

export interface PdfDocument {
	doc: jsPDF;
	pageWidth: number;
	pageHeight: number;
	margin: number;
	maxWidth: number;
}

export function createPdfDocument(
	options: PdfDocumentOptions = {},
): PdfDocument {
	const { orientation = "p", margin = 20 } = options;
	const doc = new jsPDF(orientation, "mm", "a4");
	const pageWidth = doc.internal.pageSize.getWidth();
	const pageHeight = doc.internal.pageSize.getHeight();
	const maxWidth = pageWidth - margin * 2;

	return {
		doc,
		pageWidth,
		pageHeight,
		margin,
		maxWidth,
	};
}

export async function addLogoToDocument(
	doc: jsPDF,
	pageWidth: number,
	y = 10,
	logoWidth = 60,
	logoHeight = 15,
): Promise<void> {
	try {
		const base64Logo = await loadImageAsBase64(LOGO_PATH);
		doc.addImage(
			base64Logo,
			"PNG",
			pageWidth / 2 - logoWidth / 2,
			y,
			logoWidth,
			logoHeight,
			undefined,
			"MEDIUM",
		);
	} catch (e) {
		console.warn("Failed to load logo:", e);
	}
}

export interface SignatureBlockOptions {
	president?: BoardMember;
	vicePresident?: BoardMember;
	date?: string;
}

export function addSignatureBlock(
	doc: jsPDF,
	y: number,
	margin: number,
	pageWidth: number,
	options: SignatureBlockOptions = {},
): void {
	const {
		president = DEFAULT_BOARD_MEMBERS.president,
		vicePresident = DEFAULT_BOARD_MEMBERS.vicePresident,
		date = getTodayGermanDate(),
	} = options;

	doc.setFontSize(11);
	doc.setFont("helvetica", "normal");
	doc.setTextColor(PDF_COLORS.text[0], PDF_COLORS.text[1], PDF_COLORS.text[2]);

	doc.text(vicePresident.name, margin, y);
	doc.text(vicePresident.title, margin, y + 6);
	doc.text(`Munich, ${date}`, margin, y + 12);

	const rightX = pageWidth - margin - 60;
	doc.text(president.name, rightX, y);
	doc.text(president.title, rightX, y + 6);
	doc.text(`Munich, ${date}`, rightX, y + 12);
}
