import { type CoercingValidator, compile } from "@earendil-works/pi-schema";
import { formats } from "@earendil-works/pi-schema/formats";
import type { Tool, ToolCall } from "../types.ts";

// 为每个模式对象编译一个校验器。工具模式长时间复用，借助 WeakMap 在工具释放后自动清理对应条目。
const validatorCache = new WeakMap<object, CoercingValidator>();

function getValidator(schema: Tool["parameters"]): CoercingValidator {
	const cached = validatorCache.get(schema);
	if (cached) {
		return cached;
	}
	// 若 $ref 没有指向任何定义（如 MCP 服务模式中的悬空引用），仅拒绝该位置的值，避免所有工具调用都失败。
	const validator = compile(schema, { formats, coerce: true, unresolvedRefs: "reject" });
	validatorCache.set(schema, validator);
	return validator;
}

/**
 * 将 pi-schema 的错误路径（JSON Pointer）转为提供给模型的点分路径，
 * 如 `/edits/0/oldText` 转为 `edits.0.oldText`。
 */
function formatValidationPath(pointer: string): string {
	if (pointer === "") return "root";
	return pointer
		.slice(1)
		.split("/")
		.map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"))
		.join(".");
}

/**
 * 按名称查找工具，并按其 JSON Schema 校验工具调用参数。
 * @param tools 工具定义数组
 * @param toolCall 模型发起的工具调用
 * @returns 校验通过的参数
 * @throws 找不到工具或校验失败时抛出错误。
 */
export function validateToolCall(tools: Tool[], toolCall: ToolCall): any {
	const tool = tools.find((t) => t.name === toolCall.name);
	if (!tool) {
		throw new Error(`Tool "${toolCall.name}" not found`);
	}
	return validateToolArguments(tool, toolCall);
}

/**
 * 按工具的 JSON Schema 校验参数，支持 pi-schema 构建器、TypeBox 和普通对象。
 * 先调用 pi-schema 的 `parse()` 转换类型。模型常用字符串 `"42"` 表示数字，用单个值表示数组，或用 `null` 表示省略的可选属性。
 * @param tool 含 JSON Schema 的工具定义
 * @param toolCall 模型发起的工具调用
 * @returns 校验通过且必要时已经类型转换的参数
 * @throws 校验失败时抛出包含格式化错误消息的异常。
 */
export function validateToolArguments(tool: Tool, toolCall: ToolCall): any {
	if (toolCall.argumentsError) {
		throw new Error(`Invalid arguments for tool "${toolCall.name}": ${toolCall.argumentsError}`);
	}
	// 传递副本，避免工具修改参数时更改会话记录中的工具调用。
	const result = getValidator(tool.parameters).parse(structuredClone(toolCall.arguments));
	if (result.ok) {
		return result.value;
	}

	const errors = result.errors.map((error) => `  - ${formatValidationPath(error.path)}: ${error.message}`).join("\n");

	const errorMessage = `Validation failed for tool "${toolCall.name}":\n${errors}\n\nReceived arguments:\n${JSON.stringify(toolCall.arguments, null, 2)}`;

	throw new Error(errorMessage);
}
