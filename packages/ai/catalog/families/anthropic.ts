// 各服务端通用的 Claude 模型规则。ID 可能使用连字符（claude-opus-4-8）、点号（claude-opus-4.8）、前缀（anthropic/claude-opus-4.8）或日期后缀（claude-opus-5-20260723）。

import type { Model, ThinkingLevelMap } from "../../src/types.ts";
import { type ChatModel, mergeCompat, mergeThinking, type ProviderContext } from "../define.ts";
import { normalizeModelsDevModel } from "../sources/models-dev.ts";

function stripPrefix(modelId: string): string {
	return modelId.toLowerCase().replace(/^~?anthropic\//, "");
}

/** 支持逐条消息通过 `output_config` 调整推理强度的模型。 */
export function supportsClaudeMidConvoEffort(modelId: string): boolean {
	const id = stripPrefix(modelId);
	return (
		/^claude-opus-(?:5|5[.-]5)(?:-\d{8})?$/.test(id) ||
		/^claude-(?:sonnet|haiku)-5[.-]5(?:-\d{8})?$/.test(id) ||
		/^claude-(?:fable|mythos)-5[.-][12](?:-\d{8})?$/.test(id)
	);
}

/** 对话开始后仍接受系统消息和工具变更的模型。 */
export function supportsClaudeMidConvoChanges(modelId: string): boolean {
	return (
		/^claude-opus-(?:4[.-]8|5(?:[.-]5)?)(?:-\d{8})?$/.test(modelId) ||
		/^claude-(?:sonnet|haiku)-5[.-]5(?:-\d{8})?$/.test(modelId) ||
		/^claude-(?:fable|mythos)-5(?:[.-][12])?(?:-\d{8})?$/.test(modelId)
	);
}

/** 允许逐条消息调整推理强度。 */
export function enableClaudeMidConvoEffort(model: Model<"anthropic-messages">): void {
	mergeCompat(model, { supportsMidConvoEffort: true });
}

function idIncludesAny(modelId: string, fragments: readonly string[]): boolean {
	return fragments.some((fragment) => modelId.includes(fragment));
}

const ADAPTIVE_THINKING = [
	"opus-4-6",
	"opus-4.6",
	"opus-4-7",
	"opus-4.7",
	"opus-4-8",
	"opus-4.8",
	"opus-5",
	"opus.5",
	"sonnet-4-6",
	"sonnet-4.6",
	"sonnet-5",
	"sonnet.5",
	"haiku-5",
	"haiku.5",
	"fable-5",
	"mythos-5",
];
/** OpenRouter 的 `~anthropic/claude-*-latest` 别名始终指向各系列最新模型，这些模型都使用自适应思考。 */
function isClaudeLatestAlias(modelId: string): boolean {
	return /^~anthropic\/claude-[a-z]+-latest$/.test(modelId);
}

const TEMPERATURE_UNSUPPORTED = [
	"opus-4-7",
	"opus-4.7",
	"opus-4-8",
	"opus-4.8",
	"opus-5",
	"opus.5",
	"sonnet-5",
	"sonnet.5",
	"haiku-5-5",
	"haiku-5.5",
];
const MAX_EFFORT_ONLY = ["opus-4-6", "opus-4.6", "sonnet-4-6", "sonnet-4.6"];
const XHIGH_AND_MAX_EFFORT = [
	"opus-4-7",
	"opus-4.7",
	"opus-4-8",
	"opus-4.8",
	"opus-5",
	"opus.5",
	"sonnet-5",
	"sonnet.5",
	"haiku-5",
	"haiku.5",
];

/**
 * 按 Anthropic 自适应思考文档，所有支持该模式的 Claude 模型均可使用 max。只有 Opus 4.7、4.8、5，
 * Sonnet 5，Haiku 5.5 和 Fable 5 支持 xhigh。
 */
export function applyClaudeFamilyRules(model: ChatModel, ctx: ProviderContext): void {
	if (idIncludesAny(model.id, MAX_EFFORT_ONLY)) mergeThinking(model, { max: "max" });
	if (idIncludesAny(model.id, XHIGH_AND_MAX_EFFORT)) mergeThinking(model, { xhigh: "xhigh", max: "max" });
	if (model.id.includes("fable-5")) mergeThinking(model, { xhigh: "xhigh", max: "max" });
	if (cannotTurnThinkingOff(model, ctx)) mergeThinking(model, { off: null });
	if (model.api !== "anthropic-messages") return;
	const messagesModel = model as Model<"anthropic-messages">;
	if (isClaudeLatestAlias(model.id) || idIncludesAny(model.id, ADAPTIVE_THINKING)) {
		mergeCompat(messagesModel, { forceAdaptiveThinking: true });
	}
	if (idIncludesAny(model.id.toLowerCase(), TEMPERATURE_UNSUPPORTED)) {
		mergeCompat(messagesModel, { supportsTemperature: false });
	}
}

/**
 * 检查 models.dev 上 Anthropic 自己的条目是否缺少思考开关。此类模型（Opus 5.5、Sonnet 5.5、Fable 5.x）在各服务端均拒绝 `thinking: {type: "disabled"}`。
 * 多数其他服务端在所有 Claude 条目中都省略了开关（#12429），需通过 `canonical_id` 查找 Anthropic 的条目。
 * Vercel 网关没有思考元数据，使用带 `anthropic/` 前缀的点分 ID，也有 `-batch` 和 `-fast` 变体。
 */
function cannotTurnThinkingOff(model: ChatModel, ctx: ProviderContext): boolean {
	const canonicalId = ctx.modelsDevSource(model)?.canonicalId ?? `anthropic/${anthropicModelId(model.id)}`;
	if (!canonicalId.startsWith("anthropic/")) return false;
	const entry = ctx.sources.modelsDev.anthropic?.models?.[canonicalId.slice("anthropic/".length)];
	const options = entry && normalizeModelsDevModel(entry).reasoningOptions;
	return options !== undefined && !options.some((option) => option.type === "toggle");
}

function anthropicModelId(modelId: string): string {
	return stripPrefix(modelId)
		.replace(/[-:](?:batch|fast)$/, "")
		.replace(/(\d)\.(\d)/g, "$1-$2");
}

/** models.dev 可能先列出 Opus 5.5、Sonnet 5.5 和 Haiku 5.5，稍后才补齐推理强度元数据。 */
export const CLAUDE_55_THINKING_LEVELS: ThinkingLevelMap = {
	minimal: null,
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
};
