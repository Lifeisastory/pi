import type { ToolDefinition } from "../extensions/types.ts";
import { createReadTool, type ReadToolDetails, type ReadToolOptions } from "./execution/read.ts";
import { readRenderers } from "./renderers/read.ts";

export * from "./execution/read.ts";

export function createReadToolDefinition(
	cwd: string,
	options?: ReadToolOptions,
): ToolDefinition<ReturnType<typeof createReadTool>["parameters"], ReadToolDetails | undefined> {
	return { ...createReadTool(cwd, options), ...readRenderers };
}
