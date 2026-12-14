import type { ToolDefinition } from "../extensions/types.ts";
import { type BashToolDetails, type BashToolOptions, createBashTool } from "./execution/bash.ts";
import { createShellRenderers } from "./renderers/bash.ts";

export * from "./execution/bash.ts";

export type BashRenderState = {
	startedAt: number | undefined;
	endedAt: number | undefined;
	interval: NodeJS.Timeout | undefined;
};

export function createBashToolDefinition(
	cwd: string,
	options?: BashToolOptions,
): ToolDefinition<ReturnType<typeof createBashTool>["parameters"], BashToolDetails | undefined, BashRenderState> {
	return { ...createBashTool(cwd, options), ...createShellRenderers("$") };
}
