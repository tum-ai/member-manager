import type { User } from "@supabase/supabase-js";
import type { FastifyRequest } from "fastify";

export interface AuthenticatedRequest extends FastifyRequest {
	user: User;
}

declare module "fastify" {
	interface FastifyInstance {
		/** Charges one request to the signed-in member's budget (see `app.ts`). */
		consumeUserRateLimit: ReturnType<FastifyInstance["createRateLimit"]>;
	}
}
