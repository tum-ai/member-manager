/**
 * Builds a Content-Disposition value from a user-supplied filename. The plain
 * `filename` is limited to safe ASCII so quotes, control characters and
 * non-Latin text can neither break the header nor make Node reject it;
 * `filename*` carries the real name per RFC 6266 / RFC 5987.
 */
export function contentDisposition(
	disposition: "inline" | "attachment",
	filename: string,
): string {
	const cleaned = filename.trim();
	const asciiFallback =
		cleaned.replace(/[^A-Za-z0-9._ -]/g, "_").replace(/^\.+/, "_") ||
		"download";
	if (asciiFallback === cleaned) {
		return `${disposition}; filename="${asciiFallback}"`;
	}
	const encoded = encodeURIComponent(cleaned || "download").replace(
		/['()*]/g,
		(char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}
