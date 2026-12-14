import type { ProviderEnv } from "../types.ts";

let procEnvCache: Map<string, string> | null = null;

/**
 * Bun 编译的二进制文件在 Linux 沙箱中可能得到空的 process.env，尽管 /proc/self/environ 仍有环境数据。
 * 这里保留独立的 restoreSandboxEnv() 兜底逻辑。pi-ai 可被直接调用，
 * 不能依赖代码智能体入口提前修复 process.env。
 * https://github.com/oven-sh/bun/issues/27802
 */
function getBunSandboxEnvValue(name: string): string | undefined {
	if (typeof process === "undefined" || !process.versions?.bun || Object.keys(process.env).length > 0) {
		return undefined;
	}

	if (procEnvCache === null) {
		procEnvCache = new Map();
		try {
			const { readFileSync } = require("node:fs") as {
				readFileSync(path: string, encoding: BufferEncoding): string;
			};
			const data = readFileSync("/proc/self/environ", "utf-8");
			for (const entry of data.split("\0")) {
				const idx = entry.indexOf("=");
				if (idx > 0) {
					procEnvCache.set(entry.slice(0, idx), entry.slice(idx + 1));
				}
			}
		} catch {
			// /proc/self/environ 可能不存在或不可读。
		}
	}

	return procEnvCache.get(name);
}

/** 依次从提供商专属覆盖值、process.env 和 Bun 沙箱兜底逻辑读取环境变量，使直接使用 pi-ai 时也能生效。 */
export function getProviderEnvValue(name: string, env?: ProviderEnv): string | undefined {
	return (
		env?.[name] ||
		(typeof process !== "undefined" ? process.env[name] : undefined) ||
		getBunSandboxEnvValue(name) ||
		undefined
	);
}
