import type {
	AgentTool,
	AgentToolParams,
	AgentToolResult,
	AgentToolUpdateCallback,
	ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { TSchema } from "typebox";

/** Optional per-call overrides supplied by a session. Direct Agent calls use the factory defaults. */
export interface ToolExecutionContext {
	cwd: string;
	model?: Pick<Model<Api>, "id" | "provider" | "input" | "inputLimits">;
	thinkingLevel?: ThinkingLevel;
	sessionManager?: {
		getSessionId(): string;
		getSessionFile(): string | undefined;
	};
}

/** Executable tool and its prompt metadata. The UI attaches renderers separately. */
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
