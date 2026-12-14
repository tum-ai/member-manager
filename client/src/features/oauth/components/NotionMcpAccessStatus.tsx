import {
	MCP_ACCESS_AREA_LABELS,
	MCP_ACCESS_AREAS,
	type OwnMcpAccess,
} from "@member-manager/shared";
import { Bot } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { InfoBox } from "@/components/ui/info-box";
import { Skeleton } from "@/components/ui/skeleton";

const STATUS_TEXT: Record<
	OwnMcpAccess["status"],
	(role: OwnMcpAccess["role"]) => { summary: string; detail: string }
> = {
	none: () => ({
		summary: "not requested yet",
		detail:
			"Connect an AI app to the TUM.ai Notion MCP to ask the admins for access.",
	}),
	pending: () => ({
		summary: "waiting for approval",
		detail: "An admin will review your request.",
	}),
	approved: (role) => ({
		summary: `approved as ${role ?? "editor"}`,
		detail:
			role === "reader"
				? "Your AI apps can search and read TUM.ai's Notion workspace."
				: "Your AI apps can read and edit TUM.ai's Notion workspace as you.",
	}),
	denied: () => ({
		summary: "declined",
		detail: "Ask an admin if you think this is a mistake.",
	}),
};

/**
 * "Notion MCP access: …" on /connected-apps, with the Notion areas the
 * member's AI apps reach while approved.
 */
export function NotionMcpAccessStatus({
	access,
	isLoading,
	hasError,
}: {
	access: OwnMcpAccess | null;
	isLoading: boolean;
	hasError: boolean;
}): JSX.Element | null {
	if (isLoading) {
		return <Skeleton className="h-16 w-full rounded-xl" />;
	}
	if (hasError || !access) {
		return null;
	}
	const { summary, detail } = STATUS_TEXT[access.status](access.role);
	return (
		<InfoBox
			variant={access.status === "denied" ? "destructive" : "brand"}
			className="flex gap-3 p-4 text-sm"
			data-testid="notion-mcp-access-status"
		>
			<Bot className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden />
			<div className="space-y-1.5">
				<p className="font-medium">Notion MCP access: {summary}</p>
				<p className="text-muted-foreground">{detail}</p>
				{access.status === "approved" && access.areas.length > 0 ? (
					<div className="flex flex-wrap items-center gap-1.5">
						<span className="text-muted-foreground">Notion areas:</span>
						<ul className="flex flex-wrap gap-1.5" aria-label="Notion areas">
							{MCP_ACCESS_AREAS.filter((area) =>
								access.areas.includes(area),
							).map((area) => (
								<li key={area}>
									<Badge variant="accent">{MCP_ACCESS_AREA_LABELS[area]}</Badge>
								</li>
							))}
						</ul>
					</div>
				) : null}
			</div>
		</InfoBox>
	);
}
