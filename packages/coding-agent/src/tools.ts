export {
	type BashOperations,
	type BashSpawnContext,
	type BashSpawnHook,
	type BashToolDetails,
	type BashToolInput,
	type BashToolOptions,
	createBashTool,
	createLocalBashOperations,
} from "./core/tools/execution/bash.ts";
export {
	createEditTool,
	type EditOperations,
	type EditToolDetails,
	type EditToolInput,
	type EditToolOptions,
} from "./core/tools/execution/edit.ts";
export {
	createFindTool,
	type FindOperations,
	type FindToolDetails,
	type FindToolInput,
	type FindToolOptions,
} from "./core/tools/execution/find.ts";
export {
	createGrepTool,
	type GrepOperations,
	type GrepToolDetails,
	type GrepToolInput,
	type GrepToolOptions,
} from "./core/tools/execution/grep.ts";
export {
	createLsTool,
	type LsOperations,
	type LsToolDetails,
	type LsToolInput,
	type LsToolOptions,
} from "./core/tools/execution/ls.ts";
export {
	createLocalPowerShellOperations,
	createPowerShellTool,
	type PowerShellOperations,
	type PowerShellSpawnContext,
	type PowerShellSpawnHook,
	type PowerShellToolDetails,
	type PowerShellToolInput,
	type PowerShellToolOptions,
} from "./core/tools/execution/powershell.ts";
export {
	createReadTool,
	type ReadOperations,
	type ReadToolDetails,
	type ReadToolInput,
	type ReadToolOptions,
} from "./core/tools/execution/read.ts";
export {
	createWriteTool,
	type WriteOperations,
	type WriteToolInput,
	type WriteToolOptions,
} from "./core/tools/execution/write.ts";
export { withFileMutationQueue } from "./core/tools/file-mutation-queue.ts";
export {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	formatSize,
	type TruncationOptions,
	type TruncationResult,
	truncateHead,
	truncateLine,
	truncateTail,
} from "./core/tools/truncate.ts";

import type { AgentTool } from "@earendil-works/pi-agent-core";
import { type BashToolOptions, createBashTool } from "./core/tools/execution/bash.ts";
import { createEditTool, type EditToolOptions } from "./core/tools/execution/edit.ts";
import { createFindTool, type FindToolOptions } from "./core/tools/execution/find.ts";
import { createGrepTool, type GrepToolOptions } from "./core/tools/execution/grep.ts";
import { createLsTool, type LsToolOptions } from "./core/tools/execution/ls.ts";
import { createPowerShellTool, type PowerShellToolOptions } from "./core/tools/execution/powershell.ts";
import { createReadTool, type ReadToolOptions } from "./core/tools/execution/read.ts";
import { createWriteTool, type WriteToolOptions } from "./core/tools/execution/write.ts";

export type { BuiltInTool, ToolExecutionContext } from "./core/tools/execution/types.ts";

export type Tool = AgentTool<any>;
const factories = {
	read: (cwd, options) => createReadTool(cwd, options?.read),
	bash: (cwd, options) => createBashTool(cwd, options?.bash),
	powershell: (cwd, options) => createPowerShellTool(cwd, options?.powershell),
	edit: (cwd, options) => createEditTool(cwd, options?.edit),
	write: (cwd, options) => createWriteTool(cwd, options?.write),
	grep: (cwd, options) => createGrepTool(cwd, options?.grep),
	find: (cwd, options) => createFindTool(cwd, options?.find),
	ls: (cwd, options) => createLsTool(cwd, options?.ls),
} satisfies Record<keyof ToolsOptions, (cwd: string, options?: ToolsOptions) => Tool>;

export type ToolName = keyof typeof factories;
export type LocalTool = ReturnType<(typeof factories)[ToolName]>;
export const allToolNames = new Set(Object.keys(factories) as ToolName[]);

export interface ToolsOptions {
	read?: ReadToolOptions;
	bash?: BashToolOptions;
	powershell?: PowerShellToolOptions;
	write?: WriteToolOptions;
	edit?: EditToolOptions;
	grep?: GrepToolOptions;
	find?: FindToolOptions;
	ls?: LsToolOptions;
}

/** Local code agent defaults. Expose a single shell and all file and search tools. */
export function createLocalTools(
	cwd: string,
	options?: ToolsOptions,
	shell: "bash" | "powershell" = process.platform === "win32" ? "powershell" : "bash",
): LocalTool[] {
	const names: ToolName[] = ["read", shell, "edit", "write", "grep", "find", "ls"];
	return names.map((name) => createTool(name, cwd, options));
}

export function createTool(toolName: ToolName, cwd: string, options?: ToolsOptions): LocalTool {
	if (!Object.hasOwn(factories, toolName)) throw new Error(`Unknown tool name: ${toolName}`);
	return factories[toolName](cwd, options);
}

export function createCodingTools(cwd: string, options?: ToolsOptions): Tool[] {
	return [
		factories.read(cwd, options),
		factories.bash(cwd, options),
		factories.edit(cwd, options),
		factories.write(cwd, options),
	];
}

export function createReadOnlyTools(cwd: string, options?: ToolsOptions): Tool[] {
	return [
		factories.read(cwd, options),
		factories.grep(cwd, options),
		factories.find(cwd, options),
		factories.ls(cwd, options),
	];
}

export function createAllTools(cwd: string, options?: ToolsOptions): Record<ToolName, Tool> {
	return {
		read: factories.read(cwd, options),
		bash: factories.bash(cwd, options),
		powershell: factories.powershell(cwd, options),
		edit: factories.edit(cwd, options),
		write: factories.write(cwd, options),
		grep: factories.grep(cwd, options),
		find: factories.find(cwd, options),
		ls: factories.ls(cwd, options),
	};
}
