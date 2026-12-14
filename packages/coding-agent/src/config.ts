/** 从包元数据读取版本与默认配置目录名。各路径在调用时解析，以便启动脚本或测试覆盖智能体目录。 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizePath } from "./utils/paths.ts";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
export const APP_NAME = "pi";
export const CONFIG_DIR_NAME: string = pkg.piConfig.configDir;
export const VERSION: string = pkg.version;
export const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
export const ENV_SESSION_DIR = "PI_CODING_AGENT_SESSION_DIR";

/** 优先使用 PI_CODING_AGENT_DIR。未指定时，凭据、工具和会话默认位于用户主目录下的 .pi/agent。 */
export function getAgentDir(): string {
	const dir = process.env[ENV_AGENT_DIR];
	return dir ? normalizePath(dir) : join(homedir(), CONFIG_DIR_NAME, "agent");
}

export function getAuthPath(): string {
	return join(getAgentDir(), "auth.json");
}
export function getBinDir(): string {
	return join(getAgentDir(), "bin");
}
export function getSessionsDir(): string {
	return join(getAgentDir(), "sessions");
}
