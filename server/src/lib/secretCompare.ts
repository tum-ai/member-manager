import { createHash, timingSafeEqual } from "node:crypto";

// Hash both sides to a fixed 32-byte digest before comparing so timingSafeEqual
// always receives equal-length inputs. This removes the length-dependent early
// return, which would otherwise leak the secret's length via response timing.
export function constantTimeEquals(a: string, b: string): boolean {
	const aHash = createHash("sha256").update(a).digest();
	const bHash = createHash("sha256").update(b).digest();
	return timingSafeEqual(aHash, bHash);
}

/** True when `authorization` is exactly `Bearer <secret>` and the secret is set. */
export function matchesBearerSecret(
	authorization: string | undefined,
	secret: string | undefined,
): boolean {
	const expected = secret?.trim();
	if (!expected || !authorization) return false;
	return constantTimeEquals(authorization, `Bearer ${expected}`);
}
