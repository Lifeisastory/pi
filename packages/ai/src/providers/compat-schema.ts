import {
	type Annotations,
	arr,
	bool,
	nul,
	num,
	opt,
	type Properties,
	type Static,
	str,
	union,
} from "@earendil-works/pi-schema";
import { ModelCostSchema } from "./model-schema.ts";
import { openObject, stringLiteral, stringRecord } from "./schema-builders.ts";

function sessionAffinityFormat(options?: Annotations<"openai" | "openai-nosession" | "openrouter">) {
	return union([stringLiteral("openai"), stringLiteral("openai-nosession"), stringLiteral("openrouter")], options);
}

export const SessionAffinityFormatSchema = sessionAffinityFormat({
	description: "用于会话亲和性的请求头格式，让相关请求尽量路由到同一实例。",
});

function thinkingTokenBudgetField(
	options?: Annotations<"thinking_token_budget" | "thinking_budget" | "thinking_budget_tokens">,
) {
	return union(
		[
			stringLiteral("thinking_token_budget"),
			stringLiteral("thinking_budget"),
			stringLiteral("thinking_budget_tokens"),
		],
		options,
	);
}

export const ThinkingTokenBudgetFieldSchema = thinkingTokenBudgetField({
	description:
		'限制推理 token 数的顶层请求字段。vLLM 使用 "thinking_token_budget"，Qwen、DashScope 和 SGLang 使用 "thinking_budget"，llama.cpp 使用 "thinking_budget_tokens"。',
});

export const ChatTemplateKwargValueSchema = union([
	str(),
	num(),
	bool(),
	nul(),
	openObject({
		$var: union([
			stringLiteral("thinking.enabled"),
			stringLiteral("thinking.effort"),
			stringLiteral("thinking.budget"),
		]),
		omitWhenOff: opt(bool()),
	}),
]);

function percentileCutoffs(metric: string) {
	return openObject({
		p50: opt(num({ description: `${metric}的第 50 百分位数。` })),
		p75: opt(num({ description: `${metric}的第 75 百分位数。` })),
		p90: opt(num({ description: `${metric}的第 90 百分位数。` })),
		p99: opt(num({ description: `${metric}的第 99 百分位数。` })),
	});
}

export const OpenRouterRoutingSchema = openObject(
	{
		allow_fallbacks: opt(bool({ description: "是否允许备用提供商处理请求。", default: true })),
		require_parameters: opt(
			bool({
				description: "是否仅选择支持本次请求所有参数的提供商。",
				default: false,
			}),
		),
		data_collection: opt(
			union([stringLiteral("deny"), stringLiteral("allow")], {
				description: '数据收集策略。"allow" 允许提供商存储数据或用于训练，"deny" 仅选择不收集用户数据的提供商。',
				default: "allow",
			}),
		),
		zdr: opt(bool({ description: "是否仅路由到零数据留存（ZDR）端点。" })),
		enforce_distillable_text: opt(bool({ description: "是否仅路由到允许文本蒸馏的模型。" })),
		order: opt(
			arr(str(), {
				description: "按尝试顺序列出的提供商名称或标识符。某个提供商不可用时，依次尝试下一个。",
			}),
		),
		only: opt(
			arr(str(), {
				description: "本次请求仅允许使用的提供商名称或标识符列表。",
			}),
		),
		ignore: opt(arr(str(), { description: "本次请求要跳过的提供商名称或标识符列表。" })),
		quantizations: opt(
			arr(str(), {
				description:
					'用于筛选提供商的量化级别列表，例如 ["fp16", "bf16", "fp8", "fp6", "int8", "int4", "fp4", "fp32"]。',
			}),
		),
		sort: opt(
			union(
				[
					str(),
					openObject({
						by: opt(str({ description: '排序指标，例如 "price"、"throughput" 或 "latency"。' })),
						partition: opt(
							union([str(), nul()], {
								description: '分组策略，可选 "model" 或 "none"。',
								default: "model",
							}),
						),
					}),
				],
				{
					description: '排序策略。可填写 "price"、"throughput" 或 "latency" 等字符串，也可填写对象。',
				},
			),
		),
		max_price: opt(
			openObject(
				{
					prompt: opt(union([num(), str()], { description: "每百万个提示词 token 的价格。" })),
					completion: opt(union([num(), str()], { description: "每百万个生成 token 的价格。" })),
					image: opt(union([num(), str()], { description: "每张图片的价格。" })),
					audio: opt(union([num(), str()], { description: "每个音频单位的价格。" })),
					request: opt(union([num(), str()], { description: "每次请求的价格。" })),
				},
				{ description: "每百万个 token 的最高价格（美元）。" },
			),
		),
		preferred_min_throughput: opt(
			union([num(), percentileCutoffs("最低吞吐量（token/秒）")], {
				description: "期望的最低吞吐量，单位为 token/秒。直接填写数字时适用于 p50。",
			}),
		),
		preferred_max_latency: opt(
			union([num(), percentileCutoffs("最长延迟（秒）")], {
				description: "期望的最长延迟，单位为秒。直接填写数字时适用于 p50。",
			}),
		),
	},
	{
		description:
			"OpenRouter 路由偏好，决定请求发往哪些上游提供商。通过请求体的 provider 字段发送。详见 https://openrouter.ai/docs/guides/routing/provider-selection",
	},
);

export const VercelGatewayRoutingSchema = openObject(
	{
		only: opt(
			arr(str(), {
				description: '本次请求仅允许使用的提供商标识符，例如 ["bedrock", "anthropic"]。',
			}),
		),
		order: opt(
			arr(str(), {
				description: '按尝试顺序排列的提供商标识符，例如 ["anthropic", "openai"]。',
			}),
		),
	},
	{
		description:
			"Vercel AI Gateway 路由偏好，决定网关将请求转发给哪些上游提供商。详见 https://vercel.com/docs/ai-gateway/models-and-providers/provider-options",
	},
);

export const AnthropicAllowedFallbackModelSchema = openObject(
	{
		provider: str({ minLength: 1 }),
		model: str({ minLength: 1 }),
		cost: ModelCostSchema,
	},
	{ description: "Anthropic 服务端在模型拒答时使用的备用模型及其本地计价信息。" },
);

function optionalCompatBoolean(options?: Annotations<boolean>) {
	return opt(bool(options));
}

function optionalSessionAffinityFormat(options?: Annotations<"openai" | "openai-nosession" | "openrouter">) {
	return opt(sessionAffinityFormat(options));
}

function optionalPromptCacheKeyMode(options?: Annotations<"auto" | "enabled" | "disabled">) {
	return opt(union([stringLiteral("auto"), stringLiteral("enabled"), stringLiteral("disabled")], options));
}

const OpenAICompletionsCompatProperties = {
	supportsStore: opt(
		bool({
			description: "提供商是否支持 store 字段。默认根据 URL 自动判断。",
		}),
	),
	supportsDeveloperRole: optionalCompatBoolean({
		description: "对推理模型，是否用 developer 角色发送系统提示词和对话中的系统消息。仅 api.openai.com 默认启用。",
	}),
	supportsReasoningEffort: opt(
		bool({
			description: "提供商是否支持 reasoning_effort。默认根据 URL 自动判断。",
		}),
	),
	supportsUsageInStreaming: opt(
		bool({
			description: "提供商是否支持通过 stream_options.include_usage 在流式响应中返回 token 用量。",
			default: true,
		}),
	),
	supportsFinishReason: opt(
		bool({
			description: "流式响应是否包含 finish_reason。若为 false，pi 会在流结束时推断停止原因为 stop 或 toolUse。",
			default: true,
		}),
	),
	maxTokensField: opt(
		union([stringLiteral("max_completion_tokens"), stringLiteral("max_tokens")], {
			description: "限制最大 token 数的字段名。默认根据 URL 自动判断。",
		}),
	),
	requiresToolResultName: opt(bool({ description: "工具结果是否必须包含 name 字段。默认根据 URL 自动判断。" })),
	requiresAssistantAfterToolResult: opt(
		bool({
			description: "工具结果和后续用户消息之间是否必须插入一条助手消息。默认根据 URL 自动判断。",
		}),
	),
	requiresNonNullAssistantContent: opt(
		bool({
			description:
				'回放不含文本的助手消息（如仅含工具调用的消息）时，是否必须将 content 从 null 改为 ""。默认为 false。',
		}),
	),
	requiresToolsWithToolHistory: opt(
		bool({
			description:
				'历史中包含工具调用或结果，但本次请求没有可用工具时，是否必须发送 "tools": []。部分 Anthropic 代理（如旧版 LiteLLM）要求此字段。默认为 false，即省略该字段。',
		}),
	),
	requiresThinkingAsText: opt(
		bool({
			description: "是否必须将思考块转成由 <thinking> 标签包裹的文本块。默认根据 URL 自动判断。",
		}),
	),
	requiresReasoningContentOnAssistantMessages: opt(
		bool({
			description:
				"启用推理时，是否必须为所有回放的助手消息补充空的 reasoning_content 字段。默认根据 URL 自动判断。",
		}),
	),
	thinkingFormat: opt(
		union(
			[
				stringLiteral("openai"),
				stringLiteral("openrouter"),
				stringLiteral("deepseek"),
				// 已弃用的别名。Ant Ling 改用 DeepSeek 开关后仍需兼容原有 models.json。
				stringLiteral("ant-ling"),
				stringLiteral("together"),
				stringLiteral("baseten"),
				stringLiteral("zai"),
				stringLiteral("qwen"),
				stringLiteral("chat-template"),
				stringLiteral("qwen-chat-template"),
				stringLiteral("string-thinking"),
			],
			{
				description:
					'推理参数格式。省略时根据提供商 URL 自动判断。"openai" 使用 reasoning_effort，"openrouter" 使用 reasoning.effort，"deepseek"（旧别名 "ant-ling" 已弃用）使用 thinking.type，"together" 使用 reasoning.enabled，"baseten" 使用可配置的 chat_template_args。后三种格式在支持时还会发送 reasoning_effort。"zai" 使用 thinking.type，"qwen" 使用顶层 enable_thinking，"qwen-chat-template" 使用 chat_template_kwargs.enable_thinking 和 preserve_thinking，"chat-template" 使用可配置的 chat_template_kwargs，"string-thinking" 使用顶层 thinking。',
			},
		),
	),
	chatTemplateKwargs: opt(
		stringRecord(ChatTemplateKwargValueSchema, {
			description:
				'thinkingFormat 为 "chat-template" 时通过 chat_template_kwargs 发送的参数。用 $var 引用由 pi 控制的 "thinking.enabled"、"thinking.effort" 或 "thinking.budget"。',
		}),
	),
	chatTemplateArgs: opt(
		stringRecord(ChatTemplateKwargValueSchema, {
			description:
				'thinkingFormat 为 "baseten" 时通过 chat_template_args 发送的参数。用 $var 引用由 pi 控制的 "thinking.enabled"、"thinking.effort" 或 "thinking.budget"。',
		}),
	),
	openRouterRouting: opt(OpenRouterRoutingSchema),
	vercelGatewayRouting: opt(VercelGatewayRoutingSchema),
	zaiToolStream: opt(
		bool({
			description: "z.ai 是否支持通过顶层 tool_stream 字段流式返回工具调用增量。",
			default: false,
		}),
	),
	thinkingTokenBudgetField: opt(
		thinkingTokenBudgetField({
			description:
				'根据 thinkingBudgets 限制推理 token 数的顶层请求字段。这些端点的推理和回答共用 max_tokens。vLLM 使用 "thinking_token_budget"，Qwen、DashScope 和 SGLang 使用 "thinking_budget"，llama.cpp 使用 "thinking_budget_tokens"。默认关闭，生成的模型目录未设置此项。',
		}),
	),
	supportsThinkingTokenBudget: opt(
		bool({
			description:
				'等价于将 thinkingTokenBudgetField 设为 "thinking_token_budget"（vLLM）。建议直接配置 thinkingTokenBudgetField。',
			default: false,
		}),
	),
	supportsOpenAIGrammarTools: optionalCompatBoolean({
		description:
			"提供商是否支持用 Lark 或正则表达式定义语法的 OpenAI 自定义工具。若为 false，有语法约束的工具会退回普通函数工具。生成模型目录时会为支持的模型启用此项。",
		default: false,
	}),
	supportsMidConvoSystemMessages: optionalCompatBoolean({
		description:
			"模型是否接受对话开始后插入的 system 或 developer 消息。若为 false，后续系统消息会并入开头的系统消息。生成模型目录时会为已验证的模型启用此项。",
		default: false,
	}),
	supportsMidConvoToolAdditions: opt(
		bool({
			description:
				"是否允许在对话中通过系统消息添加工具。依赖 supportsMidConvoSystemMessages。生成模型目录时会为支持的模型启用此项。",
			default: false,
		}),
	),
	supportsStrictMode: optionalCompatBoolean({
		description: "提供商是否支持工具定义中的 strict 字段。生成模型目录时会为支持的模型显式启用此项。",
		default: false,
	}),
	cacheControlFormat: opt(
		stringLiteral("anthropic", {
			description:
				"提示词缓存控制方式。Anthropic 会为系统提示词、最后一个工具定义，以及最后一段用户、助手或工具结果文本加上 cache_control 标记。",
		}),
	),
	sendSessionAffinityHeaders: optionalCompatBoolean({
		description: "是否根据 options.sessionId 发送会话亲和性信息。OpenRouter 端点默认启用，其他端点默认关闭。",
	}),
	sessionAffinityFormat: optionalSessionAffinityFormat({
		description:
			"会话亲和性请求头格式。openai 发送 session_id、x-client-request-id 和 x-session-affinity，openai-nosession 发送 x-client-request-id 和 x-session-affinity，openrouter 发送 x-session-id。不影响 prompt_cache_key。默认自动判断。",
	}),
	promptCacheKeyMode: optionalPromptCacheKeyMode({
		description:
			"控制请求字段 prompt_cache_key。默认值 auto 会在请求 api.openai.com 时发送，或在 supportsLongCacheRetention 为 true 且选择长期缓存时发送。enabled 在启用缓存时始终发送，适用于兼容代理。disabled 始终省略。",
	}),
	supportsLongCacheRetention: optionalCompatBoolean({
		description:
			'提供商是否支持长期保留提示词缓存。根据协议使用 prompt_cache_retention: "24h" 或 Anthropic 风格的 cache_control.ttl: "1h"。默认根据提供商和 URL 自动判断。',
	}),
	vllmPriority: opt(
		num({
			description:
				"通过顶层 priority 字段发送的 vLLM 调度优先级。数值越小，处理越早。服务端默认为 0。仅在 --scheduling-policy priority 下生效。默认关闭，生成的模型目录未设置此项。",
		}),
	),
};

export const OpenAICompletionsCompatSchema = openObject(OpenAICompletionsCompatProperties, {
	description: "兼容 OpenAI Completions 的 API 配置。自定义提供商可在此覆盖根据 URL 自动判断的结果。",
	additionalProperties: true,
});

const OpenAIResponsesCompatProperties = {
	supportsDeveloperRole: optionalCompatBoolean({
		description: "提供商是否支持使用 developer 角色代替 system。",
		default: true,
	}),
	supportsMidConvoSystemMessages: optionalCompatBoolean({
		description:
			"模型是否接受对话开始后插入的 developer 或 system 消息。若为 false，后续系统消息会并入开头的系统消息。生成模型目录时会为已验证的模型启用此项。",
		default: false,
	}),
	sessionAffinityFormat: optionalSessionAffinityFormat({
		description:
			"会话亲和性请求头格式。openai 发送 session-id 和 x-client-request-id，openai-nosession 发送 x-client-request-id，openrouter 发送 x-session-id。不影响 prompt_cache_key。默认自动判断。",
	}),
	promptCacheKeyMode: optionalPromptCacheKeyMode({
		description:
			"控制请求字段 prompt_cache_key。auto 和 enabled 在启用缓存时始终发送，disabled 始终省略，适用于拒绝此字段的兼容代理。默认为 auto。",
	}),
	supportsLongCacheRetention: optionalCompatBoolean({
		description:
			'提供商是否支持长期保留提示词缓存。GPT-5.6 及以上版本使用 prompt_cache_options.ttl: "30m"，早期模型使用 prompt_cache_retention: "24h"。',
		default: true,
	}),
	supportsStrictMode: optionalCompatBoolean({
		description:
			"提供商是否支持严格遵循 JSON Schema 的函数工具。默认值取决于 API。生成模型目录时会为 OpenAI 模型显式启用此项。",
	}),
	supportsOpenAIGrammarTools: optionalCompatBoolean({
		description:
			"是否发送用 Lark 或正则表达式定义语法的 OpenAI 自定义工具。若为 false，有语法约束的工具会退回普通函数工具。生成模型目录时会为支持的模型启用此项。",
		default: false,
	}),
	supportsAdditionalTools: opt(
		bool({
			description: "模型是否支持与消息关联的 additional_tools 输入项。",
			default: false,
		}),
	),
	supportsToolSearch: opt(
		bool({
			description: "模型是否支持由客户端执行工具搜索，将新增工具关联到对话记录中的相应位置。",
			default: false,
		}),
	),
	supportsExplicitPromptCacheMode: opt(
		bool({
			description: "模型是否接受 prompt_cache_options。早期 OpenAI 模型会拒绝此参数。",
			default: false,
		}),
	),
	supportsMidConvoEffort: opt(
		bool({
			description:
				"切换思考级别时，是否通过 configuration_update 输入项发送变更，以便保留 reasoning.effort 和提示词缓存。适用于 OpenAI Responses。",
			default: false,
		}),
	),
	supportsMaxOutputTokens: opt(
		bool({
			description: "提供商是否接受 max_output_tokens。部分使用 Codex 协议的网关会拒绝此字段。",
			default: true,
		}),
	),
};

export const OpenAIResponsesCompatSchema = openObject(OpenAIResponsesCompatProperties, {
	description: "OpenAI Responses API 的兼容性配置。",
	additionalProperties: true,
});

const AnthropicMessagesCompatProperties = {
	supportsEagerToolInputStreaming: opt(
		bool({
			description:
				"提供商是否接受逐个工具设置 eager_input_streaming。若为 false，Anthropic 适配器会省略 tools[].eager_input_streaming，并为启用工具的请求发送旧版 fine-grained-tool-streaming-2025-05-14 测试版请求头。",
			default: true,
		}),
	),
	supportsLongCacheRetention: optionalCompatBoolean({
		description: "提供商是否支持通过 cache_control.ttl 长期保留 Anthropic 缓存。",
		default: true,
	}),
	sendSessionAffinityHeaders: optionalCompatBoolean({
		description:
			"启用缓存后，是否根据 options.sessionId 发送 x-session-affinity。Fireworks 等提供商需要会话亲和性来路由提示词缓存，将请求发往同一实例可以提高缓存命中率。OpenRouter 端点默认启用，其他端点默认关闭。",
	}),
	sessionAffinityFormat: opt(
		stringLiteral("openrouter", {
			description: "会话亲和性格式。openrouter 发送 x-session-id，未设置时发送 x-session-affinity。",
		}),
	),
	supportsCacheControlOnTools: opt(
		bool({
			description:
				"提供商是否支持工具定义中的 Anthropic 风格 cache_control 标记。若为 false，工具参数会省略该字段。Fireworks 等部分兼容 Anthropic 的提供商可能会拒绝或忽略该字段。",
			default: true,
		}),
	),
	supportsTemperature: opt(
		bool({
			description: "模型是否接受 Anthropic 请求中的 temperature 字段。Claude Opus 4.7 及以上版本会拒绝非默认值。",
			default: true,
		}),
	),
	forceAdaptiveThinking: opt(
		bool({
			description:
				"是否对所有模型 ID 强制使用自适应思考（thinking.type 为 adaptive，配合 output_config.effort）。需要该格式的内置模型已在生成的元数据中启用此项。兼容 Anthropic 的自定义提供商可按上游要求为任意模型启用此项。覆盖内置模型时可设为 false 以关闭。",
			default: false,
		}),
	),
	allowEmptySignature: opt(
		bool({
			description: "是否原样回放空的思考签名，保留思考块的原始格式而不转成文本。",
			default: false,
		}),
	),
	supportsStrictTools: opt(
		bool({
			description: "提供商是否支持 Anthropic 的严格工具模式。生成模型目录时会为 Anthropic 模型显式启用此项。",
			default: false,
		}),
	),
	supportsMidConvoEffort: opt(
		bool({
			description: "模型使用的传输协议是否支持只设置 effort 的系统消息，以及思考绑定控制。",
			default: false,
		}),
	),
	supportsMidConvoSystemMessages: optionalCompatBoolean({
		description: "模型是否接受对话中的 system 角色消息。若为 false，后续系统消息会并入顶层系统提示词。",
		default: false,
	}),
	supportsMidConvoToolChanges: opt(
		bool({
			description: "模型是否接受对话中的 tool_addition 和 tool_removal 块。依赖 supportsMidConvoSystemMessages。",
			default: false,
		}),
	),
	supportsMessageThreads: optionalCompatBoolean({
		description:
			"端点是否支持 Anthropic 消息线程。携带会话 ID 的请求可只发送新增消息，从上次回复继续。baseUrl 指向 api.anthropic.com 时默认启用，其他地址默认关闭。转发 thread 请求字段的网关可设为 true。",
	}),
	allowedFallbackModels: opt(
		arr(AnthropicAllowedFallbackModelSchema, {
			maxItems: 3,
			description:
				"Anthropic 允许在服务端拒答时切换到的备用模型，以及用于计算备用回复费用的本地价格。列表缺失或为空时必须省略 fallbacks，否则 Anthropic 会拒绝没有可用备用模型的请求。",
		}),
	),
};

export const AnthropicMessagesCompatSchema = openObject(AnthropicMessagesCompatProperties, {
	description: "兼容 Anthropic Messages 的 API 配置。",
	additionalProperties: true,
});

const ProviderCompatPropertyOverrides = {
	supportsDeveloperRole: optionalCompatBoolean({
		description: "提供商是否支持使用 developer 角色代替 system。默认值取决于 API。",
	}),
	supportsMidConvoSystemMessages: optionalCompatBoolean({
		description:
			"模型是否接受对话开始后插入的 system 或 developer 消息。若为 false，后续系统消息会并入开头的系统消息。",
		default: false,
	}),
	sessionAffinityFormat: optionalSessionAffinityFormat({
		description: "会话亲和性请求头格式。默认值由 API 决定或自动判断。",
	}),
	promptCacheKeyMode: optionalPromptCacheKeyMode({
		description:
			"控制 openai-completions 和 openai-responses 的 prompt_cache_key 字段。默认值 auto 沿用各 API 的默认行为，enabled 在启用缓存时始终发送，disabled 始终省略。",
	}),
	supportsMidConvoEffort: optionalCompatBoolean({
		description:
			"切换思考级别时，是否在对话内发送变更，以便保留请求的 effort 和提示词缓存。适用于 Anthropic Messages 和 OpenAI Responses。",
		default: false,
	}),
	supportsLongCacheRetention: optionalCompatBoolean({
		description: "提供商是否支持长期保留提示词缓存。默认值由 API 决定或自动判断。",
	}),
	supportsStrictMode: optionalCompatBoolean({
		description: "提供商是否支持严格的工具模式。默认值取决于 API。",
	}),
	supportsOpenAIGrammarTools: optionalCompatBoolean({
		description:
			"提供商是否支持用 Lark 或正则表达式定义语法的 OpenAI 自定义工具。若为 false，有语法约束的工具会退回普通函数工具。",
		default: false,
	}),
	sendSessionAffinityHeaders: optionalCompatBoolean({
		description: "是否根据 options.sessionId 发送会话亲和性信息。默认值取决于 API。",
	}),
} satisfies Properties;

type UnionToIntersection<Union> = (Union extends unknown ? (value: Union) => void : never) extends (
	value: infer Intersection,
) => void
	? Intersection
	: never;

type MergedCompatProperties<PropertyGroups extends readonly Properties[], Overrides extends Properties> = Omit<
	UnionToIntersection<PropertyGroups[number]>,
	keyof Overrides
> &
	Overrides;

/**
 * models.json 中提供商级别的兼容配置不区分 API，因此需合并为超集。
 * 重复属性必须显式指定通用元数据，各 API 的专有模式仍保留各自默认值和说明。
 */
function mergeCompatProperties<const PropertyGroups extends readonly Properties[], const Overrides extends Properties>(
	propertyGroups: PropertyGroups,
	overrides: Overrides,
): MergedCompatProperties<PropertyGroups, Overrides> {
	const merged: Record<string, Properties[string]> = {};
	const duplicateNames = new Set<string>();

	for (const properties of propertyGroups) {
		for (const [name, schema] of Object.entries(properties)) {
			if (merged[name] !== undefined) {
				duplicateNames.add(name);
				if (!(name in overrides)) {
					throw new Error(`Duplicate compatibility schema property requires an override: ${name}`);
				}
			}
			merged[name] = schema;
		}
	}

	for (const name of Object.keys(overrides)) {
		if (!duplicateNames.has(name)) {
			throw new Error(`Compatibility schema override does not resolve a duplicate property: ${name}`);
		}
	}

	return { ...merged, ...overrides } as MergedCompatProperties<PropertyGroups, Overrides>;
}

/** 支持 compat 的各 API 的兼容配置模式，与 Model 的 compat 类型一致。 */
export const CompatSchemasByApi = {
	"openai-completions": OpenAICompletionsCompatSchema,
	"openai-responses": OpenAIResponsesCompatSchema,
	"anthropic-messages": AnthropicMessagesCompatSchema,
} as const;

const ProviderCompatProperties = mergeCompatProperties(
	[OpenAICompletionsCompatProperties, OpenAIResponsesCompatProperties, AnthropicMessagesCompatProperties],
	ProviderCompatPropertyOverrides,
);

export const ProviderCompatSchema = openObject(ProviderCompatProperties, {
	description: "提供商和模型的兼容性覆盖配置。",
	additionalProperties: true,
});

export type ChatTemplateKwargValue = Static<typeof ChatTemplateKwargValueSchema>;
/** models.json 中提供商和模型的兼容性覆盖配置，涵盖全部 API 的 compat 字段。 */
export type ProviderCompat = Static<typeof ProviderCompatSchema>;
/** 兼容 OpenAI 的服务端用于限制推理 token 数的顶层请求字段。 */
export type ThinkingTokenBudgetField = Static<typeof ThinkingTokenBudgetFieldSchema>;
export type SessionAffinityFormat = Static<typeof SessionAffinityFormatSchema>;
/** OpenRouter 的提供商路由偏好。 */
export interface OpenRouterRouting extends Static<typeof OpenRouterRoutingSchema> {}
/** Vercel AI Gateway 的提供商路由偏好。 */
export interface VercelGatewayRouting extends Static<typeof VercelGatewayRoutingSchema> {}
/** Anthropic 在服务端拒绝请求时可回退的模型，带本地价格元数据。 */
export interface AnthropicAllowedFallbackModel extends Static<typeof AnthropicAllowedFallbackModelSchema> {}

/** 兼容 OpenAI Chat Completions 的 API 的兼容设置。 */
export interface OpenAICompletionsCompat extends Static<typeof OpenAICompletionsCompatSchema> {}
/** OpenAI Responses API 的兼容设置。 */
export interface OpenAIResponsesCompat extends Static<typeof OpenAIResponsesCompatSchema> {}
/** 兼容 Anthropic Messages 的 API 的兼容设置。 */
export interface AnthropicMessagesCompat extends Static<typeof AnthropicMessagesCompatSchema> {}
