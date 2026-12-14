/**
 * 构造系统提示词并加载项目上下文。
 */

import { getSystemMessageText } from "@earendil-works/pi-ai";

export interface BuildSystemPromptOptions {
	/** 替换默认开头的自定义系统提示词。 */
	customPrompt?: string;
	/** before_agent_start 处理器指定的完整提示词，原样替换。 */
	forceSystemPrompt?: string;
	/** 提示词中要列出的工具，默认为 [read, bash, edit, write]。 */
	selectedTools?: string[];
	/**
	 * 已选中但在请求中隐藏声明的工具（由 `prepareLoadout` 指定）。这些工具只能通过其他工具访问，
	 * 因此也从工具列表和规则中移除。
	 */
	hiddenTools?: string[];
	/** 按工具名称索引的可选单行说明。 */
	toolSnippets?: Record<string, string>;
	/** 各工具提供的使用规则，按工具名称索引。 */
	toolGuidelines?: Record<string, string[]>;
	/** 在默认系统提示词规则之后追加的说明。 */
	promptGuidelines?: string[];
	/** 来自用户配置的追加文本，放在项目上下文和工作目录之前。 */
	appendSystemPrompt?: string;
	/** 按标签名索引的额外 XML 提示词段落。 */
	sections?: Record<string, string>;
	/**
	 * 接收提示词的模型，渲染为 `model` 段。会话根据本次请求的模型设置该段，切换模型时同步更新。
	 */
	model?: SystemPromptModel;
	/** 工作目录。 */
	cwd: string;
	/** 已预先加载的上下文文件。 */
	contextFiles?: Array<{ path: string; content: string }>;
}

/** 接收系统提示词的模型标识。 */
export interface SystemPromptModel {
	id: string;
	name: string;
	provider: string;
}

export type NormalizedBuildSystemPromptOptions = BuildSystemPromptOptions & {
	selectedTools: string[];
	hiddenTools: string[];
	toolSnippets: Record<string, string>;
	toolGuidelines: Record<string, string[]>;
	promptGuidelines: string[];
	appendSystemPrompt: string;
	sections: Record<string, string>;
	contextFiles: Array<{ path: string; content: string }>;
};

/**
 * 按名称索引并保持顺序的系统提示词段落。`preamble` 为不带标签的文本，其余段落由同名标签包裹，
 * 便于模型识别之后对该段的更新。这些内容写入对话记录的 `SystemMessage.sections`。
 */
export type SystemPromptSections = Record<string, string>;

const SYSTEM_PROMPT_SECTION_NAME = /^[a-z][a-z0-9_-]*$/;
/** 将输入规范化为可修改的结构，补齐渲染各段所需的集合。 */
export function normalizeBuildSystemPromptOptions(input: BuildSystemPromptOptions): NormalizedBuildSystemPromptOptions {
	return {
		customPrompt: input.customPrompt,
		forceSystemPrompt: input.forceSystemPrompt,
		selectedTools: [...(input.selectedTools ?? ["read", "bash", "edit", "write"])],
		hiddenTools: [...(input.hiddenTools ?? [])],
		toolSnippets: { ...(input.toolSnippets ?? {}) },
		toolGuidelines: Object.fromEntries(
			Object.entries(input.toolGuidelines ?? {}).map(([name, guidelines]) => [name, [...guidelines]]),
		),
		promptGuidelines: [...(input.promptGuidelines ?? [])],
		appendSystemPrompt: input.appendSystemPrompt ?? "",
		sections: { ...(input.sections ?? {}) },
		model: input.model ? { ...input.model } : undefined,
		cwd: input.cwd,
		contextFiles: (input.contextFiles ?? []).map((file) => ({ ...file })),
	};
}

function renderProjectContext(contextFiles: Array<{ path: string; content: string }>): string {
	return [
		"Project-specific instructions and guidelines:",
		...contextFiles.map(
			({ path, content }) => `<project_instructions path="${path}">\n${content}\n</project_instructions>`,
		),
	].join("\n\n");
}

function buildRules(
	selectedTools: string[],
	toolGuidelines: Record<string, string[]>,
	promptGuidelines: string[],
): string {
	const rules: string[] = [];
	const seen = new Set<string>();
	const addRule = (rule: string): void => {
		const normalized = rule.trim();
		if (!normalized || seen.has(normalized)) return;
		seen.add(normalized);
		rules.push(normalized);
	};

	const hasBash = selectedTools.includes("bash");
	const hasPowerShell = selectedTools.includes("powershell");
	const hasGrep = selectedTools.includes("grep");
	const hasFind = selectedTools.includes("find");
	const hasLs = selectedTools.includes("ls");

	if ((hasBash || hasPowerShell) && !hasGrep && !hasFind && !hasLs) {
		if (hasBash && hasPowerShell) {
			addRule("Use bash or PowerShell for file operations like listing, searching, and finding files");
		} else if (hasPowerShell) {
			addRule("Use PowerShell for file operations like listing, searching, and finding files");
		} else {
			addRule("Use bash for file operations like ls, rg, find");
		}
	}

	for (const name of selectedTools) {
		for (const rule of toolGuidelines[name] ?? []) addRule(rule);
	}
	for (const rule of promptGuidelines) addRule(rule);
	addRule("Be concise in your responses");
	addRule("Show file paths clearly when working with files");
	return rules.map((rule) => `- ${rule}`).join("\n");
}

function renderModel({ id, name, provider }: SystemPromptModel): string {
	const details = name === id ? `provider: ${provider}` : `id: ${id}, provider: ${provider}`;
	return `You are powered by the model ${name} (${details}).`;
}

/** 按顺序生成结构化系统提示词中可独立替换的各段。 */
export function buildSystemPromptSections(input: BuildSystemPromptOptions): SystemPromptSections {
	const options = normalizeBuildSystemPromptOptions(input);
	const {
		customPrompt,
		selectedTools,
		hiddenTools,
		toolSnippets,
		toolGuidelines,
		promptGuidelines,
		appendSystemPrompt,
		sections: customSections,
		model,
		cwd,
		contextFiles,
	} = options;

	for (const name of Object.keys(customSections)) {
		if (!SYSTEM_PROMPT_SECTION_NAME.test(name) || name === "preamble") {
			throw new Error(`Invalid system prompt section name: ${name}`);
		}
	}

	const declaredTools = selectedTools.filter((name) => !hiddenTools.includes(name));
	const promptSections: Record<string, string> = {};
	if (customPrompt) {
		promptSections.preamble = customPrompt;
	} else {
		promptSections.preamble =
			"You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.";
		const visibleTools = declaredTools.filter((name) => !!toolSnippets[name]);
		const tools =
			visibleTools.length > 0 ? visibleTools.map((name) => `- ${name}: ${toolSnippets[name]}`).join("\n") : "(none)";
		promptSections.tools = `${tools}\n\nAdditional tools may be available.`;
		promptSections.rules = buildRules(declaredTools, toolGuidelines, promptGuidelines);
	}

	if (appendSystemPrompt) promptSections.addendum = appendSystemPrompt;
	if (contextFiles.length > 0) promptSections.project_context = renderProjectContext(contextFiles);
	// 部分模型（如 Qwen4）在提示词未指明模型名称时，会在智能体轮次中显著减少推理。
	if (model) promptSections.model = renderModel(model);
	promptSections.cwd = cwd.replace(/\\/g, "/");
	for (const [name, content] of Object.entries(customSections)) {
		if (content) promptSections[name] = content;
	}

	const sections: SystemPromptSections = { preamble: promptSections.preamble };
	for (const [name, content] of Object.entries(promptSections)) {
		if (name !== "preamble") sections[name] = `<${name}>\n${content}\n</${name}>`;
	}
	return sections;
}

/**
 * `input` 对应的完整提示词状态。强制指定的整段提示词原样存放在 `content` 中，不再分段。
 * 其余情况由结构化段落承载提示词，`content` 为空。
 */
export function buildSystemPromptState(input: BuildSystemPromptOptions): {
	content: string;
	sections?: SystemPromptSections;
} {
	if (input.forceSystemPrompt !== undefined) return { content: input.forceSystemPrompt };
	return { content: "", sections: buildSystemPromptSections(input) };
}

/** 生成与回放对话中系统消息时完全一致的提示词文本。 */
export function buildSystemPrompt(input: BuildSystemPromptOptions): string {
	return getSystemMessageText({ role: "system", ...buildSystemPromptState(input), timestamp: 0 });
}

/**
 * 比较从对话记录还原的当前段落（始终非 null）与目标段落，返回 `SystemMessage.sections` 的增量补丁。
 * 没有变化时返回 undefined。
 */
export function diffSystemPromptSections(
	previous: Record<string, string | null>,
	current: SystemPromptSections,
): Record<string, string | null> | undefined {
	const patch: Record<string, string | null> = {};
	for (const [name, text] of Object.entries(current)) {
		if (previous[name] !== text) patch[name] = text;
	}
	for (const name of Object.keys(previous)) {
		if (current[name] === undefined) patch[name] = null;
	}
	return Object.keys(patch).length > 0 ? patch : undefined;
}
