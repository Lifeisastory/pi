/**
 * 虚拟模型是模型目录中的路由入口，为每个请求选择实体模型。
 *
 * `model_change`、`agent.state.model` 和 `ctx.model` 可以指向虚拟模型。路由完成后，
 * 提供商只接收实体模型的请求，助手消息也只记录实际响应的实体模型。
 *
 * 虚拟模型挂在某个提供商 ID 下，由 `ModelRuntime` 单独保存，
 * 再通过 `withVirtualModels()` 加入该提供商的目录。一个提供商可同时列出实体模型和多个虚拟模型。
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
	type AnyModel,
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	isModelType,
	lazyStream,
	type Message,
	type Model,
	type ModelThinkingLevel,
	type Provider,
	type ThinkingLevelMap,
} from "@earendil-works/pi-ai";
import type { SessionEntry } from "./session-manager.ts";

/** 虚拟模型目录项的 API ID。未先路由就发起请求会失败。 */
export const VIRTUAL_MODEL_API = "pi-virtual";

/** 用于在会话历史中存储路由状态的自定义记录类型。 */
export const VIRTUAL_MODEL_STATE_ENTRY = "pi.virtual-model-state";

/** `pi.virtual-model-state` 自定义记录的数据。 */
export interface VirtualModelStateData<TState = unknown> {
	provider: string;
	modelId: string;
	state: TState;
}

const THINKING_LEVELS: readonly ModelThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * 本次请求需要路由的原因。
 * - `user`：收到用户消息（提示、执行中补充的指令或后续消息）后的首次请求。
 * - `continuation`：智能体循环中的其他请求，例如收到工具结果或扩展消息之后。
 * - `retry`：失败后自动重试，包括上下文溢出并完成压缩后的重试。
 * - `direct`：循环之外的请求，例如生成压缩摘要或扩展调用。
 */
export type ModelRouteReason = "user" | "continuation" | "retry" | "direct";

export interface ModelRouteRequest<TState = unknown> {
	/** 所选的虚拟模型。 */
	model: Model<Api>;
	/** 选定的思考级别，具体含义由路由器决定。 */
	thinkingLevel: ModelThinkingLevel;
	reason: ModelRouteReason;
	/** `messages` 中最近一次成功响应的实体模型和思考级别。 */
	previous?: { model: Model<Api>; thinkingLevel?: ModelThinkingLevel };
	/**
	 * `retry` 时传入的失败请求，已从 `messages` 中移除。
	 * `message` 包含其 `stopReason` 和 `errorMessage`。若路由器自身失败，则无此字段。
	 */
	failed?: { model: Model<Api>; thinkingLevel?: ModelThinkingLevel; message: AssistantMessage };
	/** 该会话历史中路由器最近返回的状态。首次产生状态前以及 `direct` 请求中为 undefined。 */
	state?: TState;
	/** 本次请求的对话内容，包含系统消息。 */
	messages: readonly Message[];
	signal?: AbortSignal;
}

/** 单次请求使用的实体模型和思考级别。 */
export interface ModelRoute<TState = unknown> {
	model: Model<Api>;
	thinkingLevel: ModelThinkingLevel;
	/**
	 * 新的路由状态。返回原 `request.state` 对象或 undefined 时保留当前状态，否则写入会话历史。
	 * 状态必须可序列化为 JSON。`direct` 请求忽略此字段。
	 */
	state?: TState;
}

export interface VirtualModelDefinition<TState = unknown> {
	/** 列出该虚拟模型的提供商，也可同时提供实体模型。 */
	provider: string;
	/** 模型 ID，不得与 `provider` 下的实体模型 ID 冲突。 */
	id: string;
	name: string;
	/** 可选的思考级别，默认为 `["off"]`。 */
	thinkingLevels?: readonly ModelThinkingLevel[];
	/**
	 * 收到首次响应前显示的限制。之后使用实际响应的实体模型限制。未设置的限制按未知值 0 处理。
	 */
	contextWindow?: number;
	maxTokens?: number;
	/** 选择模型时接受的输入类型，默认支持文本和图片。路由到不支持图片的模型时，用占位符替代图片。 */
	input?: ("text" | "image")[];
	/** 为本次请求选择具有凭据的实体模型和思考级别。 */
	route(request: ModelRouteRequest<TState>): ModelRoute<TState> | Promise<ModelRoute<TState>>;
}

/** 判断模型或消息是否指向虚拟模型。路由失败时，消息中仍保留虚拟模型标识。 */
export function isVirtualModel(model: { api: string }): boolean {
	return model.api === VIRTUAL_MODEL_API;
}

/** 查找最近的成功响应。跳过请求失败、中止和路由失败的记录，因此得到的是实体模型。 */
export function findLatestResponse(messages: readonly AgentMessage[]): AssistantMessage | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted") {
			return message;
		}
	}
	return undefined;
}

/**
 * 还原会话记录中的模型选择。若最近的 `model_change` 选中虚拟模型，则该选择保持到下次切换，
 * 因为助手响应只记录路由后的实体模型。其余情况以最近一次实际响应的实体模型为准。若虚拟模型已注销，也回退到最近的实体模型。
 *
 * 只有最后一次 `model_change` 可能继续生效，因此至多需要查询一次模型目录。
 */
export function getBranchSelection(
	branch: readonly SessionEntry[],
	getModel: (provider: string, modelId: string) => Model<Api> | undefined,
): { provider: string; modelId: string } | undefined {
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type === "model_change") {
			return { provider: entry.provider, modelId: entry.modelId };
		}
		if (entry.type === "message" && entry.message.role === "assistant" && !isVirtualModel(entry.message)) {
			const response = { provider: entry.message.provider, modelId: entry.message.model };
			const change = findLastModelChange(branch, i);
			const model = change && getModel(change.provider, change.modelId);
			return change && model && isVirtualModel(model) ? change : response;
		}
	}
	return undefined;
}

function findLastModelChange(
	branch: readonly SessionEntry[],
	before: number,
): { provider: string; modelId: string } | undefined {
	for (let i = before - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type === "model_change") return { provider: entry.provider, modelId: entry.modelId };
	}
	return undefined;
}

/** 会话历史中为某个虚拟模型保存的最新路由状态。 */
export function getVirtualModelState(branch: readonly SessionEntry[], provider: string, modelId: string): unknown {
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type !== "custom" || entry.customType !== VIRTUAL_MODEL_STATE_ENTRY) continue;
		const data = entry.data as VirtualModelStateData | undefined;
		if (data?.provider === provider && data.modelId === modelId) return data.state;
	}
	return undefined;
}

/** 创建虚拟模型的目录项。 */
export function createVirtualModel(definition: Omit<VirtualModelDefinition, "route">): Model<Api> {
	const levels = definition.thinkingLevels ?? ["off"];
	const thinkingLevelMap: ThinkingLevelMap = {};
	for (const level of THINKING_LEVELS) thinkingLevelMap[level] = levels.includes(level) ? level : null;
	return {
		id: definition.id,
		name: definition.name,
		api: VIRTUAL_MODEL_API,
		provider: definition.provider,
		baseUrl: "",
		reasoning: levels.some((level) => level !== "off"),
		thinkingLevelMap,
		input: definition.input ?? ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: definition.contextWindow ?? 0,
		maxTokens: definition.maxTokens ?? 0,
	};
}

/** 处理尚未路由的虚拟模型流式请求，例如直接向 `stream()` 传入某个 API 的专用选项。 */
function unroutedStream(model: Model<Api>): AssistantMessageEventStream {
	return lazyStream(model, async () => {
		throw new Error(`Virtual model ${model.provider}/${model.id} must be routed before streaming`);
	});
}

/**
 * 向提供商目录添加虚拟模型。没有现成的提供商时，创建只列出虚拟模型且无需密钥的提供商。若注册后刷新目录时出现同名的实体聊天模型，
 * 虚拟模型会遮蔽它。可用性由提供商的认证状态决定。
 */
export function withVirtualModels(
	providerId: string,
	provider: Provider | undefined,
	virtualModels: readonly Model<Api>[],
): Provider {
	if (!provider) {
		return {
			id: providerId,
			name: providerId,
			auth: { apiKey: { name: "Virtual model", resolve: async () => ({ auth: {}, source: "virtual" }) } },
			getModels: () => virtualModels,
			stream: unroutedStream,
			streamSimple: unroutedStream,
		};
	}
	const ids = new Set(virtualModels.map((model) => model.id));
	const physical = <TModel extends AnyModel>(models: readonly TModel[]) =>
		models.filter((model) => !isVirtualModel(model) && !(isModelType(model, "chat") && ids.has(model.id)));
	const virtual = <TModel extends AnyModel>(models: readonly TModel[]) =>
		models.filter((model) => isVirtualModel(model));
	const { filterModels, filterAllModels } = provider;
	return {
		...provider,
		getModels: () => [...physical(provider.getModels()), ...virtualModels],
		getAllModels: () => [...physical(provider.getAllModels?.() ?? provider.getModels()), ...virtualModels],
		filterModels: (models, credential) => {
			const real = physical(models);
			return [...(filterModels?.(real, credential) ?? real), ...virtual(models)];
		},
		filterAllModels:
			filterAllModels &&
			((models, credential) => [...filterAllModels(physical(models), credential), ...virtual(models)]),
		stream: (model, context, options) =>
			isVirtualModel(model) ? unroutedStream(model) : provider.stream(model, context, options),
		streamSimple: (model, context, options) =>
			isVirtualModel(model) ? unroutedStream(model) : provider.streamSimple(model, context, options),
	};
}
