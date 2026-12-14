import { win32 } from "node:path";
import { cacheShellConfig, getPowerShellConfig, getShellEnv } from "../../utils/shell.ts";
import {
	type BashOperations,
	type BashSpawnContext,
	type BashSpawnHook,
	type BashToolDetails,
	type BashToolInput,
	type BashToolOptions,
	createLocalShellOperations,
	createShellTool,
	type ShellToolConfig,
} from "./bash.ts";

const UTF8_OUTPUT_PREFIX = "try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\n";

// Windows PowerShell 5.1 会将原生命令重定向的标准错误转换为错误记录，并将 $? 设为 false。
// 例如 `git push 2>&1 | Select-Object -Last 3` 在 Git 成功时也会以 1 退出（#8842）。
// PowerShell 7 没有这个问题。若最后的失败只源于此类记录且原生命令退出码为 0，则返回 0。
// 其他情况沿用 -Command 的规则，最后一条语句成功返回 0，失败返回 1。
// 单独的 `;` 能让 `Get-ChildItem |` 等未完成的语句保持语法错误，避免与后缀连起来执行。
const WINDOWS_POWERSHELL_EXIT_SUFFIX =
	'\n;\nif ($?) { exit 0 }\nif (($LASTEXITCODE -eq 0) -and ("$($Error[0].FullyQualifiedErrorId)" -like "NativeCommandError*")) { exit 0 }\nexit 1';

export const powershellToolSystemPromptContribution = {
	snippet: "Execute PowerShell commands",
	guidelines: ["You can inspect PI_* environment variables for current model and session details."],
} as const;

export type PowerShellOperations = BashOperations;
export type PowerShellSpawnContext = BashSpawnContext;
export type PowerShellSpawnHook = BashSpawnHook;
export type PowerShellToolDetails = BashToolDetails;
export type PowerShellToolInput = BashToolInput;

export interface PowerShellToolOptions
	extends Pick<BashToolOptions, "operations" | "exposeSessionEnvironment" | "spawnHook"> {}

/** 在本地 PowerShell 中执行命令，先前找到的程序消失后才重新查找。 */
export function createLocalPowerShellOperations(): PowerShellOperations {
	const resolveShellConfig = cacheShellConfig(getPowerShellConfig);
	return {
		exec: async (command, cwd, options) => {
			const shellConfig = resolveShellConfig();
			// 末尾反引号会把用户最后一行续接到后缀上，因此遇到这类命令时保留原文。
			const suffix =
				win32.basename(shellConfig.shell).toLowerCase() === "powershell.exe" && !command.endsWith("`")
					? WINDOWS_POWERSHELL_EXIT_SUFFIX
					: "";
			// 每条命令都会启动一个 pwsh，其遥测约耗时 25 毫秒。若用户或启动钩子已设置该选项，则保留原值。
			const env = options.env ?? getShellEnv();
			return createLocalShellOperations("PowerShell", () => shellConfig).exec(
				`${UTF8_OUTPUT_PREFIX}${command}${suffix}`,
				cwd,
				{ ...options, env: { ...env, POWERSHELL_TELEMETRY_OPTOUT: env.POWERSHELL_TELEMETRY_OPTOUT ?? "1" } },
			);
		},
	};
}

const powershellToolConfig: ShellToolConfig = {
	name: "powershell",
	label: "powershell",
	shellName: "PowerShell",
	promptSnippet: powershellToolSystemPromptContribution.snippet,
	promptGuidelines: powershellToolSystemPromptContribution.guidelines,
	tempFilePrefix: "pi-powershell",
};

export function createPowerShellTool(cwd: string, options?: PowerShellToolOptions): ReturnType<typeof createShellTool> {
	return createShellTool(cwd, powershellToolConfig, {
		...options,
		operations: options?.operations ?? createLocalPowerShellOperations(),
	});
}
