import type { ToolDefinition } from "../extensions/types.ts";
import type { BashRenderState } from "./bash.ts";
import {
	createPowerShellTool,
	type PowerShellToolDetails,
	type PowerShellToolOptions,
} from "./execution/powershell.ts";
import { createShellRenderers } from "./renderers/bash.ts";

export * from "./execution/powershell.ts";

export function createPowerShellToolDefinition(
	cwd: string,
	options?: PowerShellToolOptions,
): ToolDefinition<
	ReturnType<typeof createPowerShellTool>["parameters"],
	PowerShellToolDetails | undefined,
	BashRenderState
> {
	return { ...createPowerShellTool(cwd, options), ...createShellRenderers("PS>") };
}
