import type { Model } from "../../src/types.ts";
import {
	type ChatModel,
	defineProvider,
	mergeCompat,
	mergeThinking,
	modelsDevModels,
	withInputLimits,
} from "../define.ts";
import {
	enableOpenAiGrammarTools,
	enableOpenAiMidConvoSystemMessages,
	OPENAI_LONG_CONTEXT_INPUT_THRESHOLD,
	OPENAI_MID_CONVO_EFFORT_MODEL_IDS,
	OPENAI_STANDARD_COSTS,
	OPENAI_TOOL_SEARCH_MODEL_IDS,
	withOpenAiLongContextPricing,
} from "../families/openai.ts";

const BASE_URL = "https://api.openai.com/v1";

// models.dev 列出了该别名，但 OpenAI API 不接受它。
const UNSUPPORTED_MODEL_IDS = new Set(["gpt-5.6"]);

// 直连 OpenAI 时默认使用短上下文价格档。用户仍可覆盖配置扩大上下文，因此限长后的模型要保留长上下文价格信息。
const SHORT_CONTEXT_CAPPED_MODEL_IDS = new Set([
	"gpt-5.4",
	"gpt-5.5",
	"gpt-5.6-sol",
	"gpt-5.6-terra",
	"gpt-5.6-luna",
	"gpt-6-astra",
	"gpt-6-sol",
	"gpt-6-luna",
	"gpt-6.1-sol",
	"gpt-6.1-terra",
	"gpt-6.2-astra",
	"gpt-6.2-sol",
	"gpt-6.3-astra",
]);
const LONG_CONTEXT_PRICING_MODEL_IDS = new Set([...SHORT_CONTEXT_CAPPED_MODEL_IDS, "gpt-5.4-pro", "gpt-5.5-pro"]);

const NONE_REASONING_MODEL_IDS = new Set([
	"gpt-5.1",
	"gpt-5.2",
	"gpt-5.3-codex",
	"gpt-5.4",
	"gpt-5.4-mini",
	"gpt-5.4-nano",
	"gpt-5.5",
	"gpt-5.6-sol",
	"gpt-5.6-terra",
	"gpt-5.6-luna",
	"gpt-6-sol",
	"gpt-6-luna",
]);

function correctUpstream(model: ChatModel): ChatModel {
	if (SHORT_CONTEXT_CAPPED_MODEL_IDS.has(model.id)) {
		model.contextWindow = OPENAI_LONG_CONTEXT_INPUT_THRESHOLD;
		model.maxTokens = 128000;
	}
	if (LONG_CONTEXT_PRICING_MODEL_IDS.has(model.id)) {
		model.cost = withOpenAiLongContextPricing(OPENAI_STANDARD_COSTS[model.id] ?? model.cost);
	}
	// models.dev 把 gpt-5-pro 的输入子上限 272000 误作输出上限，实际为 128000。
	// 此修正也用于派生的 Azure 副本。
	if (model.id === "gpt-5-pro") model.maxTokens = 128000;
	return model;
}

export default defineProvider({
	id: "openai",
	// 不启用 skipDeprecated。OpenAI 公告下线计划后，models.dev 就会标记为已弃用，
	// 但模型直到实际下线前仍可使用，届时才会移出目录。
	models: (ctx) =>
		modelsDevModels(ctx, "openai", {
			api: "openai-responses",
			baseUrl: BASE_URL,
			// 音频模型只通过 Chat Completions 提供。
			protocol: "responses",
			include: (source) => !UNSUPPORTED_MODEL_IDS.has(source.id),
			map: correctUpstream,
		}),
	finalize: (model) => {
		if (model.api !== "openai-responses") return;
		const responsesModel = model as Model<"openai-responses">;
		if (NONE_REASONING_MODEL_IDS.has(model.id)) mergeThinking(model, { off: "none" });
		if (model.id === "gpt-5.5") mergeThinking(model, { minimal: null });
		mergeCompat(responsesModel, { supportsStrictMode: true });
		enableOpenAiGrammarTools(model);
		if (OPENAI_TOOL_SEARCH_MODEL_IDS.has(model.id)) {
			mergeCompat(responsesModel, { supportsAdditionalTools: true, supportsToolSearch: true });
		}
		enableOpenAiMidConvoSystemMessages(model, { proxy: false });
		// OpenAI 从 GPT-5.6 系列起对提示词缓存写入计费，这些模型才接受 prompt_cache_options，旧模型会拒绝该参数。
		// https://developers.openai.com/api/docs/guides/prompt-caching
		if (model.cost.cacheWrite > 0) mergeCompat(responsesModel, { supportsExplicitPromptCacheMode: true });
		// 省略 promptCache，Pi 不为 OpenAI 预热提示词缓存。GPT-5.6 之前的缓存没有固定有效期，也不收写入费，
		// 难以安排刷新且节省有限。
		// 从 GPT-5.6 起，条目保留 30 分钟（ttl: "12h" 时保留 12 小时，写入费翻倍），足以覆盖 Pi 的 30 分钟空闲预热窗口。真实请求还会续期，预热收益有限。该判断依据文档，未经实测。
		if (OPENAI_MID_CONVO_EFFORT_MODEL_IDS.has(model.id)) {
			mergeCompat(responsesModel, { supportsMidConvoEffort: true });
		}
		withInputLimits(model, { maxRequestBytes: 512 * 1024 * 1024, images: { maxPerRequest: 1500 } });
	},
});
