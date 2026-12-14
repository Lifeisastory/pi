// 本文件由 catalog/generate.ts 自动生成。
// 请勿手动编辑，在 packages/ai 下运行 npm run generate-models 更新。

import values from "./data/anthropic.json" with { type: "json" };
import { flattenChatModelCatalog, type ChatModelCatalog } from "../model-catalog.ts";

export const ANTHROPIC_MODELS: ChatModelCatalog<typeof values, "anthropic"> =
	flattenChatModelCatalog("anthropic", values);
