// 延迟加载 Anthropic Messages 实现，列举模型时无需初始化 SDK。

import type { ProviderStreams } from "../types.ts";
import { lazyApi } from "./lazy.ts";

export const anthropicMessagesApi = (): ProviderStreams => lazyApi(() => import("./anthropic-messages.ts"));
