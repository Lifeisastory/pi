// 在首次请求时加载 Responses 实现，避免在注册提供商时加载 SDK。

import type { ProviderStreams } from "../types.ts";
import { lazyApi } from "./lazy.ts";

export const openAIResponsesApi = (): ProviderStreams => lazyApi(() => import("./openai-responses.ts"));
