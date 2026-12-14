/** 为 SDK 的摘要函数绑定 pi-ai 的默认模型调用。代码会话也可以直接通过 engine.ts 注入自己的请求函数。 */

import { completeSimple } from "@earendil-works/pi-ai/compat";
import { createSummarizer } from "./engine.ts";

export * from "./engine.ts";

export const { completeSummarization, generateSummary, generateSummaryWithUsage, compact } =
	createSummarizer(completeSimple);
