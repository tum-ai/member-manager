import {
	MCP_ACCESS_AREA_LABELS,
	MCP_ACCESS_AREAS,
	type McpAccessArea,
} from "@member-manager/shared";
import { useId } from "react";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { toggleArea } from "@/features/admin/adminMcpAccessUtils";

/**
 * Checkboxes for the Notion areas nomcp opens to a member. The only checked
 * area is disabled, so the picked areas are never empty.
 */
export function McpAccessAreaPicker({
	name,
	value,
	disabled,
	onChange,
}: {
	/** The member's name, for the group's accessible label. */
	name: string;
	value: readonly McpAccessArea[];
	disabled: boolean;
	onChange: (areas: McpAccessArea[]) => void;
}): JSX.Element {
	const id = useId();
	return (
		<fieldset
			className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"
			aria-label={`Notion areas for ${name}`}
		>
			<span className="text-muted-foreground">Notion areas:</span>
			{MCP_ACCESS_AREAS.map((area) => {
				const checked = value.includes(area);
				const isLast = checked && value.length === 1;
				return (
					<div key={area} className="flex items-center gap-2">
						<Checkbox
							id={`${id}-${area}`}
							checked={checked}
							disabled={disabled || isLast}
							title={isLast ? "At least one area is needed" : undefined}
							onCheckedChange={(next) =>
								onChange(toggleArea(value, area, next === true))
							}
						/>
						<Label htmlFor={`${id}-${area}`} className="font-normal">
							{MCP_ACCESS_AREA_LABELS[area]}
						</Label>
					</div>
				);
			})}
		</fieldset>
	);
}

/** The member's areas as badges, in the canonical order. */
export function McpAccessAreaBadges({
	areas,
}: {
	areas: readonly McpAccessArea[];
}): JSX.Element {
	return (
		<ul className="flex flex-wrap gap-1.5" aria-label="Notion areas">
			{MCP_ACCESS_AREAS.filter((area) => areas.includes(area)).map((area) => (
				<li key={area}>
					<Badge variant="accent">{MCP_ACCESS_AREA_LABELS[area]}</Badge>
				</li>
			))}
		</ul>
	);
}
