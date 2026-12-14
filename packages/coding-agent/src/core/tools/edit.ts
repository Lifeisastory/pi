import type { ToolDefinition } from "../extensions/types.ts";
import { createEditTool, type EditToolDetails, type EditToolOptions } from "./execution/edit.ts";
import { type EditRenderState, editRenderers } from "./renderers/edit.ts";

export * from "./execution/edit.ts";

export function createEditToolDefinition(
	cwd: string,
	options?: EditToolOptions,
): ToolDefinition<ReturnType<typeof createEditTool>["parameters"], EditToolDetails | undefined, EditRenderState> {
	return { ...createEditTool(cwd, options), renderShell: "self", ...editRenderers };
}
