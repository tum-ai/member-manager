import type { FastifyInstance } from "fastify";

// Slack/Gravatar avatar CDNs don't send CORS headers, so the browser can't read
// them onto a canvas (org-tree PNG export) and logs cross-origin warnings. We
// proxy them through our own origin instead. Strictly allowlisted to avatar
// hosts so this can't be abused as an open proxy / SSRF vector.
const ALLOWED_AVATAR_HOSTS = new Set([
	"avatars.slack-edge.com",
	"a.slack-edge.com",
	"secure.gravatar.com",
]);

const AVATAR_CACHE_SECONDS = 60 * 60 * 24; // 24h
const AVATAR_FETCH_TIMEOUT_MS = 5_000;
const MAX_AVATAR_BYTES = 512 * 1024;
// Raster formats only: an SVG served from our origin could carry script.
const ALLOWED_AVATAR_CONTENT_TYPES = new Set([
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
]);

class AvatarTooLargeError extends Error {}

async function readLimitedBody(response: Response): Promise<Buffer> {
	const declaredLength = Number(response.headers.get("content-length"));
	if (Number.isFinite(declaredLength) && declaredLength > MAX_AVATAR_BYTES) {
		throw new AvatarTooLargeError();
	}
	if (!response.body) return Buffer.alloc(0);

	const chunks: Buffer[] = [];
	let size = 0;
	const reader = response.body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_AVATAR_BYTES) {
			await reader.cancel();
			throw new AvatarTooLargeError();
		}
		chunks.push(Buffer.from(value));
	}
	return Buffer.concat(chunks);
}

export async function avatarProxyRoutes(
	server: FastifyInstance,
): Promise<void> {
	server.get<{ Querystring: { url?: string } }>(
		"/avatars",
		// Rendered via <img src>, which can't carry an auth header — must stay
		// unauthenticated. The host allowlist is the safety boundary.
		{ config: { rateLimit: { max: 300, timeWindow: "1 minute" } } },
		async (request, reply) => {
			const raw = request.query.url;
			if (!raw) {
				return reply.code(400).send({ error: "Missing url" });
			}

			let target: URL;
			try {
				target = new URL(raw);
			} catch {
				return reply.code(400).send({ error: "Invalid url" });
			}

			if (
				target.protocol !== "https:" ||
				!ALLOWED_AVATAR_HOSTS.has(target.hostname)
			) {
				return reply.code(400).send({ error: "Host not allowed" });
			}

			let upstream: Response;
			try {
				// Redirects would leave the allowlisted hosts, so they are not followed.
				upstream = await fetch(target.toString(), {
					redirect: "manual",
					headers: { Accept: "image/*" },
					signal: AbortSignal.timeout(AVATAR_FETCH_TIMEOUT_MS),
				});
			} catch (error) {
				request.log.warn({ err: error }, "Avatar proxy fetch failed");
				return reply.code(502).send({ error: "Upstream fetch failed" });
			}

			const contentType = (upstream.headers.get("content-type") ?? "")
				.split(";")[0]
				.trim()
				.toLowerCase();
			if (!upstream.ok || !ALLOWED_AVATAR_CONTENT_TYPES.has(contentType)) {
				return reply.code(upstream.status === 404 ? 404 : 502).send();
			}

			let body: Buffer;
			try {
				body = await readLimitedBody(upstream);
			} catch (error) {
				if (!(error instanceof AvatarTooLargeError)) {
					request.log.warn({ err: error }, "Avatar proxy read failed");
				}
				return reply.code(502).send({ error: "Upstream response rejected" });
			}
			return (
				reply
					.header("Content-Type", contentType)
					.header("X-Content-Type-Options", "nosniff")
					.header("Content-Security-Policy", "default-src 'none'; sandbox")
					.header("Cache-Control", `public, max-age=${AVATAR_CACHE_SECONDS}`)
					// Same-origin in production, but be explicit so the image is always
					// readable cross-origin (and onto an export canvas).
					.header("Access-Control-Allow-Origin", "*")
					.header("Cross-Origin-Resource-Policy", "cross-origin")
					.send(body)
			);
		},
	);
}
