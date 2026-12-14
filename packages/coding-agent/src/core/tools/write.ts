import type { ToolDefinition } from "../extensions/types.ts";
import { createWriteTool, type WriteToolOptions } from "./execution/write.ts";
import { writeRenderers } from "./renderers/write.ts";

export * from "./execution/write.ts";

export function createWriteToolDefinition(
	cwd: string,
	options?: WriteToolOptions,
): ToolDefinition<ReturnType<typeof createWriteTool>["parameters"], undefined> {
	return { ...createWriteTool(cwd, options), ...writeRenderers };
}
