import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AuthenticatedRequest } from "../types/index.js";

/** Requests per minute and client IP for every route without its own limit. */
export const GLOBAL_RATE_LIMIT_MAX = 100;
/** Requests per minute and signed-in member, counted after authentication. */
export const USER_RATE_LIMIT_MAX = 300;

/**
 * Routes that open a document by a link token. Tokens are unguessable, but the
 * endpoints are public, so each client IP gets a small budget per route.
 */
export const PUBLIC_TOKEN_RATE_LIMIT = {
	max: 20,
	timeWindow: "1 minute",
} as const;

/** Routes that fan out to paid or slow third parties (issues, Slack, AI). */
export const EXPENSIVE_ROUTE_RATE_LIMIT = {
	max: 10,
	timeWindow: "1 minute",
} as const;

function firstHeaderValue(value: string | string[] | undefined): string {
	const raw = Array.isArray(value) ? value[0] : value;
	return raw?.split(",")[0]?.trim() ?? "";
}

/**
 * The client a request counts against. Behind Vercel `request.ip` is the
 * proxy's connection, so every visitor would share one bucket. Vercel
 * overwrites `x-vercel-forwarded-for` on every request, so unlike a plain
 * `x-forwarded-for` a caller cannot choose it. Outside Vercel the socket
 * address is used and forwarded headers are ignored.
 */
export function clientRateLimitKey(
	request: Pick<FastifyRequest, "headers" | "ip">,
	onVercel: boolean = Boolean(process.env.VERCEL),
): string {
	if (onVercel) {
		const forwarded = firstHeaderValue(
			request.headers["x-vercel-forwarded-for"],
		);
		if (forwarded) return forwarded;
	}
	return request.ip;
}

export function userRateLimitKey(userId: string): string {
	return `user:${userId}`;
}

interface RateLimitSetupOptions {
	isProduction: boolean;
	globalMax?: number;
	userMax?: number;
}

/**
 * Registers the per-client limit and the per-member budget that
 * `enforceUserRateLimit` charges. Counters live in memory, so each function
 * instance keeps its own budget; that is a floor on abuse, not an exact global
 * quota. Outside production loopback callers (local dev, and the E2E suite
 * that fires everything from one host) are exempt; production has no
 * exemptions.
 */
export async function registerRateLimits(
	server: FastifyInstance,
	{
		isProduction,
		globalMax = GLOBAL_RATE_LIMIT_MAX,
		userMax = USER_RATE_LIMIT_MAX,
	}: RateLimitSetupOptions,
): Promise<void> {
	await server.register(rateLimit, {
		max: globalMax,
		timeWindow: "1 minute",
		keyGenerator: (request) => clientRateLimitKey(request),
		allowList: isProduction ? [] : ["127.0.0.1", "::1"],
	});

	server.decorate(
		"consumeUserRateLimit",
		server.createRateLimit({
			max: userMax,
			timeWindow: "1 minute",
			keyGenerator: (request) =>
				userRateLimitKey((request as AuthenticatedRequest).user.id),
			allowList: () => !isProduction,
		}),
	);
}

/**
 * Charges one request to the signed-in member's budget. Call it right after
 * `request.user` is set. Returns true when the request was refused and the
 * 429 reply has been sent.
 */
export async function enforceUserRateLimit(
	request: FastifyRequest,
	reply: FastifyReply,
): Promise<boolean> {
	const limit = await request.server.consumeUserRateLimit(request);
	if (limit.isAllowed || !limit.isExceeded) return false;

	request.log.warn(
		{ userId: (request as AuthenticatedRequest).user.id },
		"Member rate limit exceeded",
	);
	await reply
		.status(429)
		.header("retry-after", String(limit.ttlInSeconds))
		.send({ error: "Too many requests. Please slow down." });
	return true;
}
