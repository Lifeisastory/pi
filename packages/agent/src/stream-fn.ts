/** 管理宿主注册的默认流式请求函数。显式传入的 streamFn 优先于此处的默认值。 */

import type { StreamFn } from "./types.ts";

let defaultStreamFn: StreamFn | undefined;

/**
 * 设置调用方省略 streamFn 时，Agent 和底层循环使用的后备流式请求函数。
 * 宿主可在这里注册默认模型运行时，避免 pi-agent-core 直接依赖提供商目录或兼容层。
 */
export function setDefaultStreamFn(streamFn: StreamFn | undefined): void {
	defaultStreamFn = streamFn;
}

export function getDefaultStreamFn(): StreamFn {
	if (!defaultStreamFn) {
		throw new Error("No default stream function configured. Pass streamFn explicitly or call setDefaultStreamFn().");
	}
	return defaultStreamFn;
}
