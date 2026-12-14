import type { ToolDefinition } from "../extensions/types.ts";
import { createGrepTool, type GrepToolDetails, type GrepToolOptions } from "./execution/grep.ts";
import { grepRenderers } from "./renderers/grep.ts";

export * from "./execution/grep.ts";

export function createGrepToolDefinition(
	cwd: string,
	options?: GrepToolOptions,
): ToolDefinition<ReturnType<typeof createGrepTool>["parameters"], GrepToolDetails | undefined> {
	return { ...createGrepTool(cwd, options), ...grepRenderers };
}
