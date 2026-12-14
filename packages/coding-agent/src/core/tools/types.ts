import type {
	AgentTool,
	AgentToolParams,
	AgentToolResult,
	AgentToolUpdateCallback,
	ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { TSchema } from "typebox";

/** 会话可为单次调用覆盖这些选项。直接通过 Agent 调用时使用工厂函数的默认值。 */
export interface ToolExecutionContext {
	cwd: string;
	model?: Pick<Model<Api>, "id" | "provider" | "input" | "inputLimits">;
	thinkingLevel?: ThinkingLevel;
	sessionManager?: {
		getSessionId(): string;
		getSessionFile(): string | undefined;
	};
}

/** 可执行工具及其提示词元数据。 */
export interface BuiltInTool<TParams extends TSchema, TDetails> extends AgentTool<TParams, TDetails> {
	promptSnippet: string;
	promptGuidelines?: string[];
	outputSchema?: TSchema;
	execute: (
		toolCallId: string,
		params: AgentToolParams<TParams>,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<TDetails>,
		ctx?: ToolExecutionContext,
	) => Promise<AgentToolResult<TDetails>>;
}
