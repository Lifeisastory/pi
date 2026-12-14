import type { ToolDefinition } from "../extensions/types.ts";
import { createFindTool, type FindToolDetails, type FindToolOptions } from "./execution/find.ts";
import { findRenderers } from "./renderers/find.ts";

export * from "./execution/find.ts";

export function createFindToolDefinition(
	cwd: string,
	options?: FindToolOptions,
): ToolDefinition<ReturnType<typeof createFindTool>["parameters"], FindToolDetails | undefined> {
	return { ...createFindTool(cwd, options), ...findRenderers };
}
