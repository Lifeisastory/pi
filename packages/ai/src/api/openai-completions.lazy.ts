// 延迟加载 Chat Completions 实现，让只查询模型目录的调用方跳过 SDK 初始化。

import type { ProviderStreams } from "../types.ts";
import { lazyApi } from "./lazy.ts";

export const openAICompletionsApi = (): ProviderStreams => lazyApi(() => import("./openai-completions.ts"));
