import type { ToolDefinition } from "../extensions/types.ts";
import { createLsTool, type LsToolDetails, type LsToolOptions } from "./execution/ls.ts";
import { lsRenderers } from "./renderers/ls.ts";

export * from "./execution/ls.ts";

export function createLsToolDefinition(
	cwd: string,
	options?: LsToolOptions,
): ToolDefinition<ReturnType<typeof createLsTool>["parameters"], LsToolDetails | undefined> {
	return { ...createLsTool(cwd, options), ...lsRenderers };
}
