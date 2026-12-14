import type { OwnMcpAccess } from "@member-manager/shared";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NotionMcpAccessStatus } from "./NotionMcpAccessStatus";

const renderStatus = (access: OwnMcpAccess | null, state = {}) =>
	render(
		<NotionMcpAccessStatus
			access={access}
			isLoading={false}
			hasError={false}
			{...state}
		/>,
	);

describe("NotionMcpAccessStatus", () => {
	it.each([
		[{ status: "none", role: null, areas: [] }, "not requested yet"],
		[{ status: "pending", role: null, areas: [] }, "waiting for approval"],
		[
			{ status: "approved", role: "editor", areas: ["main"] },
			"approved as editor",
		],
		[
			{ status: "approved", role: "reader", areas: ["main"] },
			"approved as reader",
		],
		[{ status: "denied", role: null, areas: [] }, "declined"],
	] satisfies Array<
		[OwnMcpAccess, string]
	>)("shows %o as %s", (access, summary) => {
		renderStatus(access);

		expect(screen.getByTestId("notion-mcp-access-status")).toHaveTextContent(
			`Notion MCP access: ${summary}`,
		);
	});

	it("tells a reader they can only read", () => {
		renderStatus({ status: "approved", role: "reader", areas: ["main"] });

		expect(screen.getByText(/can search and read/)).toBeVisible();
	});

	it("lists the Notion areas while approved", () => {
		renderStatus({
			status: "approved",
			role: "editor",
			areas: ["main", "dev"],
		});

		const areas = within(screen.getByRole("list", { name: "Notion areas" }))
			.getAllByRole("listitem")
			.map((item) => item.textContent);
		expect(areas).toEqual(["Main (Home of TUM.ai)", "Dev"]);
	});

	it("lists no areas unless approved", () => {
		renderStatus({ status: "pending", role: null, areas: [] });

		expect(screen.queryByRole("list", { name: "Notion areas" })).toBeNull();
	});

	it("shows nothing while loading or after an error", () => {
		const { container, rerender } = renderStatus(null, { hasError: true });
		expect(container).toBeEmptyDOMElement();

		rerender(
			<NotionMcpAccessStatus access={null} isLoading hasError={false} />,
		);
		expect(screen.queryByTestId("notion-mcp-access-status")).toBeNull();
	});
});
