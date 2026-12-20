import { SLACK_WORKSPACE_NOT_ALLOWED_ERROR } from "@member-manager/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
	checkAdminRole,
	checkBoardRole,
	checkContractsAdmin,
	checkContractsCreate,
	checkEducationalCourseAccess,
	checkEducationalCourseAdministrator,
	checkEducationalCourseParticipant,
	checkFinanceViewer,
	checkPartnerManager,
	checkReimbursementReviewer,
	checkTumaiDaysManager,
} from "../lib/auth.js";
import { ForbiddenError } from "../lib/errors.js";
import {
	inspectBearerToken,
	OAUTH_CLIENT_TOKEN_ERROR,
} from "../lib/oauthClientTokens.js";
import { enforceUserRateLimit } from "../lib/rateLimits.js";
import {
	getSlackTeamIds,
	isAllowedWorkspaceUser,
} from "../lib/slackWorkspace.js";
import { getSupabase } from "../lib/supabase.js";
import type { AuthenticatedRequest } from "../types/index.js";

export async function authenticate(
	request: FastifyRequest,
	reply: FastifyReply,
) {
	const authHeader = request.headers.authorization;

	if (!authHeader) {
		return reply.status(401).send({ error: "Missing Authorization header" });
	}

	const token = authHeader.replace("Bearer ", "");

	// Supabase accepts tokens it issued to OAuth apps (nomcp) like browser
	// sessions, so refuse them before asking it (lib/oauthClientTokens.ts).
	const inspection = inspectBearerToken(token);
	if (inspection.kind === "oauth_client") {
		request.log.warn(
			{ clientId: inspection.clientId },
			"Rejected an OAuth app access token",
		);
		return reply.status(401).send({ error: OAUTH_CLIENT_TOKEN_ERROR });
	}
	if (inspection.kind === "malformed") {
		return reply.status(401).send({ error: "Invalid token" });
	}

	const {
		data: { user },
		error,
		// biome-ignore lint/suspicious/noExplicitAny: Vercel type resolution workaround
	} = await (getSupabase().auth as any).getUser(token);

	if (error || !user) {
		return reply.status(401).send({ error: "Invalid token" });
	}

	// A valid Supabase session is not enough: Slack sign-in accepts any
	// workspace, so only TUM.ai workspace members get through. 401 makes the
	// client drop the session.
	if (!isAllowedWorkspaceUser(user)) {
		request.log.warn(
			{ userId: user.id, slackTeamIds: getSlackTeamIds(user) },
			"Rejected user outside the allowed Slack workspace",
		);
		return reply.status(401).send({ error: SLACK_WORKSPACE_NOT_ALLOWED_ERROR });
	}

	// Attach user to request
	(request as AuthenticatedRequest).user = user;

	// Charge the member's own budget, so one heavy or abusive account is
	// throttled even when it shares an IP with everyone else.
	if (await enforceUserRateLimit(request, reply)) {
		return reply;
	}
}

export async function requireAdmin(
	request: FastifyRequest,
	reply: FastifyReply,
) {
	const user = (request as AuthenticatedRequest).user;

	try {
		const isAdmin = await checkAdminRole(user.id);

		if (!isAdmin) {
			return reply
				.status(403)
				.send({ error: "Unauthorized: Admin access required" });
		}
	} catch (error) {
		request.log.error(
			{ err: error, userId: user?.id },
			"Failed to check admin role",
		);
		return reply.status(500).send({ error: "Internal Server Error" });
	}
}

export async function requireEducationalCourseParticipant(
	request: FastifyRequest,
) {
	const user = (request as AuthenticatedRequest).user;
	if (!(await checkEducationalCourseParticipant(user.id))) {
		throw new ForbiddenError("Educational course participant access required");
	}
}

export async function requireEducationalCourseAdministrator(
	request: FastifyRequest,
) {
	const user = (request as AuthenticatedRequest).user;
	if (!(await checkEducationalCourseAdministrator(user.id))) {
		throw new ForbiddenError(
			"Educational course administrator access required",
		);
	}
}

export async function requireEducationalCourseAccess(request: FastifyRequest) {
	const user = (request as AuthenticatedRequest).user;
	if (!(await checkEducationalCourseAccess(user.id))) {
		throw new ForbiddenError("Educational course access required");
	}
}

export async function requireContractsAdmin(
	request: FastifyRequest,
	reply: FastifyReply,
) {
	const user = (request as AuthenticatedRequest).user;

	try {
		const allowed = await checkContractsAdmin(user.id);

		if (!allowed) {
			return reply
				.status(403)
				.send({ error: "Contracts admin access required" });
		}
	} catch (error) {
		request.log.error(
			{ err: error, userId: user?.id },
			"Failed to check contracts admin permission",
		);
		return reply.status(500).send({ error: "Internal Server Error" });
	}
}

export async function requireContractsCreate(
	request: FastifyRequest,
	reply: FastifyReply,
) {
	const user = (request as AuthenticatedRequest).user;

	try {
		const allowed = await checkContractsCreate(user.id);

		if (!allowed) {
			return reply
				.status(403)
				.send({ error: "Contract submission access required" });
		}
	} catch (error) {
		request.log.error(
			{ err: error, userId: user?.id },
			"Failed to check contracts create permission",
		);
		return reply.status(500).send({ error: "Internal Server Error" });
	}
}

export async function requireBoardMember(
	request: FastifyRequest,
	reply: FastifyReply,
) {
	const user = (request as AuthenticatedRequest).user;

	try {
		const allowed = await checkBoardRole(user.id);

		if (!allowed) {
			return reply.status(403).send({ error: "Board access required" });
		}
	} catch (error) {
		request.log.error(
			{ err: error, userId: user?.id },
			"Failed to check board role",
		);
		return reply.status(500).send({ error: "Internal Server Error" });
	}
}

export async function requireReimbursementReviewer(
	request: FastifyRequest,
	reply: FastifyReply,
) {
	const user = (request as AuthenticatedRequest).user;

	try {
		const canReview = await checkReimbursementReviewer(user.id);

		if (!canReview) {
			return reply
				.status(403)
				.send({ error: "Finance review access required" });
		}
	} catch (error) {
		request.log.error(
			{ err: error, userId: user?.id },
			"Failed to check reimbursement reviewer role",
		);
		return reply.status(500).send({ error: "Internal Server Error" });
	}
}

export async function requirePartnerManager(
	request: FastifyRequest,
	reply: FastifyReply,
) {
	const user = (request as AuthenticatedRequest).user;

	try {
		const allowed = await checkPartnerManager(user.id);
		if (!allowed) {
			return reply.status(403).send({
				error: "Partner management access required",
			});
		}
	} catch (error) {
		request.log.error(
			{ err: error, userId: user?.id },
			"Failed to check partner management permission",
		);
		return reply.status(500).send({ error: "Internal Server Error" });
	}
}

// Coarse gate for the finance tool's read views: a full reviewer (LnF/admin) or
// a department-scoped viewer. The exact department scope is resolved per request
// in the handler via resolveFinanceViewerScope.
export async function requireFinanceViewer(
	request: FastifyRequest,
	reply: FastifyReply,
) {
	const user = (request as AuthenticatedRequest).user;

	try {
		const allowed = await checkFinanceViewer(user.id);

		if (!allowed) {
			return reply.status(403).send({ error: "Finance access required" });
		}
	} catch (error) {
		request.log.error(
			{ err: error, userId: user?.id },
			"Failed to check finance viewer access",
		);
		return reply.status(500).send({ error: "Internal Server Error" });
	}
}

export async function requireTumaiDaysManager(
	request: FastifyRequest,
	reply: FastifyReply,
) {
	const user = (request as AuthenticatedRequest).user;

	try {
		const allowed = await checkTumaiDaysManager(user.id);

		if (!allowed) {
			return reply.status(403).send({
				error: "Unauthorized: TUM.ai Days management access required",
			});
		}
	} catch (error) {
		request.log.error(
			{ err: error, userId: user?.id },
			"Failed to check TUM.ai Days manager role",
		);
		return reply.status(500).send({ error: "Internal Server Error" });
	}
}

export async function requireCronOrTumaiDaysManager(
	request: FastifyRequest,
	reply: FastifyReply,
) {
	const authHeader = request.headers.authorization;
	const cronSecret = process.env.CRON_SECRET;

	if (cronSecret && authHeader === `Bearer ${cronSecret}`) {
		return;
	}

	await authenticate(request, reply);
	if (reply.sent) return;

	await requireTumaiDaysManager(request, reply);
}
