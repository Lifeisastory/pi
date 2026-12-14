// 将存储的调用链快照转为便于终端阅读的文本，保留片段层级、事件时间和跨片段链接。

import type { SpanAttributes, StoredSpan } from "./index.ts";

// 已存储的 ID、名称或消息可能通过载体来自其他进程。应先转义 C0、C1 控制字符和 DEL，避免将它们原样交给终端或查看器。
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/** 将 `text` 中的控制字符逐一转义为 `\uXXXX`。 */
function escaped(text: string): string {
	return text.replace(CONTROL, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** 将 `ms` 四舍五入到微秒，与适配器记录片段时间的精度一致。 */
function microseconds(ms: number): number {
	return Math.round(ms * 1000) / 1000;
}

function formatAttributes(attributes: Readonly<SpanAttributes> = {}): string {
	return Object.entries(attributes)
		.map(([key, value]) => ` ${escaped(key)}=${JSON.stringify(value)}`)
		.join("");
}

/**
 * 按时间先后将已存储的片段渲染为一组树，找不到父片段的节点视为根。时长以毫秒表示，精确到微秒。转义 ID、名称、
 * 属性键和错误消息中的控制字符，属性值按 JSON 输出。
 */
export function renderTrace(spans: readonly StoredSpan[]): string {
	const byId = new Map(spans.map((span) => [span.id, span]));
	const roots: StoredSpan[] = [];
	const children = new Map<string, StoredSpan[]>();
	for (const span of [...byId.values()].sort((left, right) => left.startedMs - right.startedMs)) {
		if (span.parentId === undefined || !byId.has(span.parentId)) {
			roots.push(span);
		} else {
			const siblings = children.get(span.parentId);
			if (siblings === undefined) children.set(span.parentId, [span]);
			else siblings.push(span);
		}
	}

	const lines: string[] = [];
	// 逆序压栈使弹出顺序与开始时间一致，也避免深调用链耗尽递归栈。
	const pending = roots.reverse().map((span) => ({ span, depth: 0 }));
	while (pending.length > 0) {
		const { span, depth } = pending.pop()!;
		const indent = "  ".repeat(depth);
		let error = "";
		if (span.status.status === "error") {
			error = " error";
			if (span.status.error !== undefined) {
				error += ` ${escaped(span.status.error.name)}: ${escaped(span.status.error.message)}`;
			}
		}
		lines.push(
			`${indent}${escaped(span.name)}${formatAttributes(span.attributes)} (${microseconds(span.endedMs - span.startedMs)}ms)${error}`,
		);
		for (const event of span.events) {
			lines.push(
				`${indent}  · ${escaped(event.name)}${formatAttributes(event.attributes)} (+${microseconds(event.timeMs)}ms)`,
			);
		}
		for (const link of span.links) {
			const ids = `trace ${escaped(link.traceId)} span ${escaped(link.spanId)}`;
			lines.push(`${indent}  → link ${ids}${formatAttributes(link.attributes)}`);
		}
		const descendants = children.get(span.id) ?? [];
		for (let index = descendants.length - 1; index >= 0; index--) {
			pending.push({ span: descendants[index]!, depth: depth + 1 });
		}
	}
	return lines.join("\n");
}
