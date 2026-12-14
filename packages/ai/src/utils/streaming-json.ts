/**
 * 增量、容错地解析分片到达的 JSON，例如流式工具调用参数。
 * `StreamingJsonParser.append()` 仅读取每个分片一次，总耗时和内存用量随输入长度线性增长。
 * `snapshot()` 返回已读内容的普通 JSON 值。
 * 快照返回后不再改变。每份新快照复制尚未闭合的容器（开放路径），复用已完成的容器和字符串。
 *
 * 不完整文本遵循 `parseStreamingJson()` 的规则。
 * - 未闭合字符串显示已读字符，未完成的转义序列等收齐后再显示。
 * - 未闭合容器显示已读成员和元素。键或值尚未开始的成员暂时省略。
 * - 未读完的字面量只要匹配 `true`、`false` 或 `null` 的前缀，即显示相应值。已读数字能组成数值时即显示，忽略尚无数字的指数部分。
 *
 * 与 `repairJson()` 和 `parseStreamingJson()` 一样宽容地处理错误输入。
 * 保留字符串中的原始控制字符与非法转义（如 `\d`），容忍缺失的逗号和冒号，丢弃位置错误的值和未知单词，忽略根值之后的文本。
 * 解析器从不抛错。若需要最终精确值，请在接收完后用 `parseToolCallArguments()` 等完整解析一次。
 *
 * 与 `parseStreamingJson()` 处理未完成文本的差异：保留未闭合字符串末尾的空白；
 * 含原始控制字符或非法转义的字符串在接收期间就可见；丢弃 `NaN` 和 `Infinity`。
 *
 * `append()` 还按顺序返回本次变更，供维护独立副本的调用方增量更新。
 * 键、数组项或完整值出现时报告 `set`（新字符串用首段文本设置一次，新容器先设为空），已有字符串延长时报告 `append`。
 * 未结束的数字和字面量暂不报告。嵌套超过 32 层的容器在闭合时才以一次 `set` 报告完整值，以限制路径长度。
 *
 * 复制开放路径的成本取决于其中的成员和元素数量。每次 `append()` 按文本长度加固定值累积复制额度，
 * `snapshot()` 消耗额度，不足时返回上一份快照。
 * 因此含有数千元素的大容器长时间未闭合时，预览可能稍有延迟，但总工作量仍随输入长度线性增长。
 */

import type { JsonValue, ToolCall } from "../types.ts";
import { parseToolCallArguments } from "./json-parse.ts";

type JsonContainer = { [key: string]: JsonValue } | JsonValue[];

/** 值在父容器中的位置。位置非法时无此字段，此值会被读取后丢弃。 */
type Slot =
	| { readonly kind: "root" }
	| { readonly kind: "member"; readonly key: string }
	| { readonly kind: "element"; readonly index: number };

/** 从根值出发的路径，由对象键和数组索引组成。 */
export type JsonPath = readonly (string | number)[];

/** 一段文本对值产生的一次变更，详见文件说明。 */
export type JsonChange =
	| { readonly kind: "set"; readonly path: JsonPath; readonly value: JsonValue }
	| { readonly kind: "append"; readonly path: JsonPath; readonly text: string };

/** 当前文本片段仍在扩展的变更。 */
type OpenChange =
	| { kind: "set"; readonly path: JsonPath; value: JsonValue }
	| { kind: "append"; readonly path: JsonPath; text: string };

/** 未闭合的对象或数组。闭合前绝不暴露 `container` 本身，快照只获取副本。 */
type Frame = {
	readonly container: JsonContainer;
	readonly slot: Slot | undefined;
	/** 报告容器变更时使用的容器位置。 */
	readonly path: JsonPath | undefined;
	/** 是否报告内部变更。若关闭，等容器闭合后一次报告完整值。 */
	readonly reportsInside: boolean;
	/** 成员或元素数量，即复制该容器的成本。 */
	size: number;
	/** 对象中最近读取的键，用于存放对应的成员值。 */
	key: string | undefined;
	phase: "key" | "colon" | "value" | "comma";
};

/** 未闭合的字符串。 */
type OpenString = {
	readonly target: "key" | "value";
	readonly slot: Slot | undefined;
	text: string;
	/** 已读的转义内容。空字符串表示没有转义，否则为反斜杠和其后最多五个字符。 */
	escape: string;
	/** 报告字符串值变更时使用的位置。 */
	readonly path: JsonPath | undefined;
	/** 只要该变更仍是当前分片的最后一项，字符串就继续扩展它。 */
	change: OpenChange | undefined;
};

// 限制变更报告的最大深度，使构建路径的成本为 O(1)。
const MAX_REPORTED_DEPTH = 32;

const ROOT_SLOT: Slot = { kind: "root" };
// 每次追加和每个新增字符带来的复制额度。固定额度保证小文档每次都能获得最新快照。
const CREDIT_PER_APPEND = 256;
const CREDIT_PER_CHARACTER = 8;
// 尚未结束的数字长度超过此值时，待结束后再显示，限制 snapshot() 的成本。
const MAX_PENDING_SCALAR_LENGTH = 64;
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const NUMBER_WITHOUT_EXPONENT_DIGITS = /^(-?(?:0|[1-9]\d*)(?:\.\d+)?)[eE][+-]?$/;
const LITERALS: readonly [string, JsonValue][] = [
	["true", true],
	["false", false],
	["null", null],
];

const QUOTE = 0x22;
const BACKSLASH = 0x5c;

/** 增量容错 JSON 解析器。规则与复杂度见文件说明。 */
export class StreamingJsonParser {
	#root: JsonValue | undefined = undefined;
	#done = false;
	readonly #stack: Frame[] = [];
	#string: OpenString | undefined = undefined;
	#scalar = "";
	#scalarSlot: Slot | undefined = undefined;
	/** 开放路径中各容器 `size + 1` 之和，即生成新快照需要复制的量。 */
	#pathCost = 0;
	#credit = 0;
	#dirty = false;
	#snapshot: JsonValue | undefined = undefined;
	/** 当前文本片段产生的变更。 */
	#changes: OpenChange[] = [];

	/** 读取下一段文本，按顺序返回产生的变更。耗时与 `text.length` 成正比。 */
	append(text: string): readonly JsonChange[] {
		this.#credit += CREDIT_PER_APPEND + CREDIT_PER_CHARACTER * text.length;
		this.#changes = [];
		if (this.#string !== undefined) this.#string.change = undefined;
		let index = 0;
		while (index < text.length && !this.#done) {
			const open = this.#string;
			if (open !== undefined) index = this.#readString(open, text, index);
			else if (this.#scalar !== "") index = this.#readScalar(text, index);
			else this.#structural(text[index++]!);
		}
		return this.#changes;
	}

	/**
	 * 返回当前已读文本对应的值。值尚未开始时为 `undefined`，否则返回此后不再变化的普通 JSON 值。
	 * 若新增文本未改变值或额度不足以复制开放路径，则复用上一份快照（详见文件说明）。
	 */
	snapshot(): JsonValue | undefined {
		if (!this.#dirty) return this.#snapshot;
		const pending = this.#pendingScalar();
		const cost = this.#pathCost + (pending === undefined ? 0 : 1);
		if (cost > this.#credit) return this.#snapshot;
		this.#credit -= cost;
		this.#dirty = false;
		this.#snapshot = this.#copyOpenPath(pending);
		return this.#snapshot;
	}

	/** 从 `start` 读取字符串内容，直至字符串或本段文本结束，返回下一位置。 */
	#readString(open: OpenString, text: string, start: number): number {
		let runStart = start;
		for (let index = start; index < text.length; index++) {
			const code = text.charCodeAt(index);
			if (open.escape !== "") {
				if (this.#continueEscape(open, text[index]!)) {
					runStart = index + 1;
					continue;
				}
				// 不属于转义序列，下方按普通字符串字符读取。
				runStart = index;
			}
			if (code === QUOTE) {
				if (index > runStart) this.#appendString(open, text.slice(runStart, index));
				this.#endString(open);
				return index + 1;
			}
			if (code === BACKSLASH) {
				if (index > runStart) this.#appendString(open, text.slice(runStart, index));
				open.escape = "\\";
				runStart = index + 1;
			}
		}
		if (text.length > runStart) this.#appendString(open, text.slice(runStart));
		return text.length;
	}

	/** 从 `start` 读取数字或字面量直至下一个分隔符，返回分隔符的位置。 */
	#readScalar(text: string, start: number): number {
		let end = start;
		while (end < text.length && !isDelimiter(text[end]!)) end++;
		if (end > start) {
			this.#scalar += text.slice(start, end);
			if (this.#scalarSlot !== undefined) this.#dirty = true;
		}
		if (end < text.length) this.#endScalar();
		return end;
	}

	/** 处理字符串以外的一个字符。 */
	#structural(char: string): void {
		switch (char) {
			case " ":
			case "\t":
			case "\n":
			case "\r":
				return;
			case '"':
				this.#startString();
				return;
			case "{":
			case "[":
				this.#openContainer(char === "{" ? {} : []);
				return;
			case "}":
			case "]":
				this.#closeContainer();
				return;
			case ":": {
				const frame = this.#stack.at(-1);
				if (frame !== undefined && !Array.isArray(frame.container) && frame.phase === "colon")
					frame.phase = "value";
				return;
			}
			case ",": {
				const frame = this.#stack.at(-1);
				if (frame !== undefined) frame.phase = Array.isArray(frame.container) ? "value" : "key";
				return;
			}
			default:
				this.#scalar = char;
				this.#scalarSlot = this.#valueSlot();
				if (this.#scalarSlot !== undefined) this.#dirty = true;
		}
	}

	/** 当前开始的值应放置的位置。此处不接受值时返回 `undefined`。 */
	#valueSlot(): Slot | undefined {
		const frame = this.#stack.at(-1);
		if (frame === undefined) return this.#root === undefined ? ROOT_SLOT : undefined;
		if (Array.isArray(frame.container)) return { kind: "element", index: frame.container.length };
		// 容忍缺少冒号，将 {"a" 1} 解析为 {"a": 1}。
		if ((frame.phase === "value" || frame.phase === "colon") && frame.key !== undefined) {
			return { kind: "member", key: frame.key };
		}
		return undefined;
	}

	#startString(): void {
		const frame = this.#stack.at(-1);
		// 容忍缺少逗号，仍读取 {"a": 1 "b": 2} 中的第二个成员。
		if (
			frame !== undefined &&
			!Array.isArray(frame.container) &&
			(frame.phase === "key" || frame.phase === "comma")
		) {
			this.#string = { target: "key", slot: undefined, text: "", escape: "", path: undefined, change: undefined };
			return;
		}
		const slot = this.#valueSlot();
		const path = this.#reportedPath(slot);
		this.#string = { target: "value", slot, text: "", escape: "", path, change: undefined };
		this.#place(slot, "");
		if (path !== undefined) this.#string.change = this.#report({ kind: "set", path, value: "" });
	}

	/** 报告变更时，最内层未闭合容器中 `slot` 对应值的路径。 */
	#reportedPath(slot: Slot | undefined): JsonPath | undefined {
		if (slot === undefined) return undefined;
		if (slot.kind === "root") return [];
		const frame = this.#stack.at(-1)!;
		if (!frame.reportsInside) return undefined;
		return [...frame.path!, slot.kind === "member" ? slot.key : slot.index];
	}

	#report(change: OpenChange): OpenChange {
		this.#changes.push(change);
		return change;
	}

	/** 用 `char` 继续读取转义序列。若它不属于该序列且需按普通字符处理，返回 false。 */
	#continueEscape(open: OpenString, char: string): boolean {
		if (open.escape === "\\") {
			const decoded = SIMPLE_ESCAPES[char];
			if (decoded !== undefined) {
				open.escape = "";
				this.#appendString(open, decoded);
				return true;
			}
			if (char === "u") {
				open.escape = "\\u";
				return true;
			}
			// 非法转义时与 repairJson() 一致，保留反斜杠并按普通字符读取后续字符。
			open.escape = "";
			this.#appendString(open, "\\");
			return false;
		}
		if (isHexDigit(char)) {
			open.escape += char;
			if (open.escape.length < 6) return true;
			const decoded = String.fromCharCode(Number.parseInt(open.escape.slice(2), 16));
			open.escape = "";
			this.#appendString(open, decoded);
			return true;
		}
		// \u 后不足四个十六进制数字时，与 repairJson() 一致，保留原文并正常读取该字符。
		const literal = open.escape;
		open.escape = "";
		this.#appendString(open, literal);
		return false;
	}

	#appendString(open: OpenString, text: string): void {
		open.text += text;
		if (open.target !== "value") return;
		this.#place(open.slot, open.text);
		if (open.path === undefined) return;
		// 此字符串产生的变更仍为最新项时直接扩展它，否则另报一次 append。
		const change = open.change;
		if (change !== undefined && this.#changes.at(-1) === change) {
			if (change.kind === "set") change.value = (change.value as string) + text;
			else change.text += text;
			return;
		}
		open.change = this.#report({ kind: "append", path: open.path, text });
	}

	#endString(open: OpenString): void {
		this.#string = undefined;
		const frame = this.#stack.at(-1);
		if (open.target === "key") {
			if (frame === undefined) return;
			frame.key = open.text;
			frame.phase = "colon";
			return;
		}
		this.#valueEnded(frame);
	}

	#endScalar(): void {
		const token = this.#scalar;
		const slot = this.#scalarSlot;
		this.#scalar = "";
		this.#scalarSlot = undefined;
		const value = scalarValue(token);
		if (value !== undefined) {
			this.#place(slot, value);
			const path = this.#reportedPath(slot);
			if (path !== undefined) this.#report({ kind: "set", path, value });
		}
		this.#valueEnded(this.#stack.at(-1));
	}

	/** 文本末尾尚未结束的标量当前可展示的值。 */
	#pendingScalar(): { readonly slot: Slot; readonly value: JsonValue } | undefined {
		const slot = this.#scalarSlot;
		const token = this.#scalar;
		if (slot === undefined || token === "" || token.length > MAX_PENDING_SCALAR_LENGTH) return undefined;
		const value = pendingScalarValue(token);
		return value === undefined ? undefined : { slot, value };
	}

	#openContainer(container: JsonContainer): void {
		const slot = this.#valueSlot();
		const path = this.#reportedPath(slot);
		this.#place(slot, container);
		this.#stack.push({
			container,
			slot,
			path,
			reportsInside: path !== undefined && path.length < MAX_REPORTED_DEPTH,
			size: 0,
			key: undefined,
			phase: Array.isArray(container) ? "value" : "key",
		});
		this.#pathCost += 1;
		this.#dirty = true;
		// 使用新容器。工作中的容器仍会改变，已报告的变更必须保持不变。
		if (path !== undefined) this.#report({ kind: "set", path, value: Array.isArray(container) ? [] : {} });
	}

	#closeContainer(): void {
		const frame = this.#stack.pop();
		// 忽略容器外多余的闭合符。
		if (frame === undefined) return;
		this.#pathCost -= frame.size + 1;
		this.#dirty = true;
		// 嵌套过深时不报告内部变更，闭合后再返回完整值。
		if (frame.path !== undefined && !frame.reportsInside) {
			this.#report({ kind: "set", path: frame.path, value: frame.container });
		}
		this.#valueEnded(this.#stack.at(-1));
	}

	/** `frame` 中的值已结束。没有 `frame` 时表示根值已结束。 */
	#valueEnded(frame: Frame | undefined): void {
		if (frame === undefined) {
			// 仅在根值出现后才忽略其后的文本。
			if (this.#root !== undefined) this.#done = true;
			return;
		}
		frame.phase = "comma";
	}

	/** 在开放路径的 `slot` 处写入值。值的位置非法则跳过。 */
	#place(slot: Slot | undefined, value: JsonValue): void {
		if (slot === undefined) return;
		this.#dirty = true;
		if (slot.kind === "root") {
			this.#root = value;
			return;
		}
		const frame = this.#stack.at(-1)!;
		if (slot.kind === "element") {
			const elements = frame.container as JsonValue[];
			if (slot.index === elements.length) {
				frame.size++;
				this.#pathCost++;
			}
			elements[slot.index] = value;
			return;
		}
		const members = frame.container as { [key: string]: JsonValue };
		if (!Object.hasOwn(members, slot.key)) {
			frame.size++;
			this.#pathCost++;
		}
		setMember(members, slot.key, value);
	}

	/** 从内向外复制开放容器生成快照，每层都引用其尚未闭合的子容器的副本。 */
	#copyOpenPath(pending: { readonly slot: Slot; readonly value: JsonValue } | undefined): JsonValue | undefined {
		if (this.#stack.length === 0) return pending?.slot.kind === "root" ? pending.value : this.#root;
		let child: JsonValue | undefined;
		let childSlot: Slot | undefined;
		for (let depth = this.#stack.length - 1; depth >= 0; depth--) {
			const frame = this.#stack[depth]!;
			const copy: JsonContainer = Array.isArray(frame.container) ? frame.container.slice() : { ...frame.container };
			if (depth === this.#stack.length - 1 && pending !== undefined) setSlot(copy, pending.slot, pending.value);
			if (child !== undefined && childSlot !== undefined) setSlot(copy, childSlot, child);
			child = copy;
			childSlot = frame.slot;
		}
		// 最外层的开放容器即根值，除非它位于非法位置。
		return childSlot?.kind === "root" ? child : this.#root;
	}
}

/**
 * 单次流式工具调用的参数状态。保留原文供结束时完整解析一次，期间用 `StreamingJsonParser` 生成部分参数。
 * 各提供商为每次调用单独保存状态，不将它写到内容块上，以免原文进入增量消息或会话记录。
 */
export class ToolCallArgumentsStream {
	#text = "";
	#parser = new StreamingJsonParser();
	#snapshot: JsonValue | undefined = undefined;
	#arguments: ToolCall["arguments"] = {};

	/** 目前已收到的参数原文。 */
	get text(): string {
		return this.#text;
	}

	/** 追加参数文本片段，返回部分参数。只要参数有变就返回新对象。 */
	append(delta: string): ToolCall["arguments"] {
		this.#text += delta;
		this.#parser.append(delta);
		return this.#partial();
	}

	/**
	 * 接收提供商给出的完整参数文本。若延续此前的文本，返回缺少的片段作为 `delta`；否则用 `text` 从头解析。
	 * 两种情况都返回 `text` 的部分参数。
	 */
	replace(text: string): { readonly delta: string | undefined; readonly arguments: ToolCall["arguments"] } {
		if (text.startsWith(this.#text)) {
			const delta = text.slice(this.#text.length);
			return { delta, arguments: delta === "" ? this.#partial() : this.append(delta) };
		}
		this.#text = "";
		this.#parser = new StreamingJsonParser();
		return { delta: undefined, arguments: this.append(text) };
	}

	/** 完整解析一次最终参数文本，并报告格式错误。 */
	finish(): Pick<ToolCall, "arguments" | "argumentsError"> {
		return parseToolCallArguments(this.#text);
	}

	#partial(): ToolCall["arguments"] {
		const snapshot = this.#parser.snapshot();
		if (snapshot === this.#snapshot) return this.#arguments;
		this.#snapshot = snapshot;
		// 工具参数必须是对象，其他类型的部分值均视为尚无参数。
		this.#arguments =
			typeof snapshot === "object" && snapshot !== null && !Array.isArray(snapshot)
				? (snapshot as ToolCall["arguments"])
				: {};
		return this.#arguments;
	}
}

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
	'"': '"',
	"\\": "\\",
	"/": "/",
	b: "\b",
	f: "\f",
	n: "\n",
	r: "\r",
	t: "\t",
};

function isDelimiter(char: string): boolean {
	return (
		char === " " ||
		char === "\t" ||
		char === "\n" ||
		char === "\r" ||
		char === "," ||
		char === ":" ||
		char === "{" ||
		char === "}" ||
		char === "[" ||
		char === "]" ||
		char === '"'
	);
}

function isHexDigit(char: string): boolean {
	return (char >= "0" && char <= "9") || (char >= "a" && char <= "f") || (char >= "A" && char <= "F");
}

/** 完整数字或字面量的值。其他内容返回 `undefined` 并丢弃。 */
function scalarValue(token: string): JsonValue | undefined {
	for (const [literal, value] of LITERALS) if (token === literal) return value;
	return NUMBER.test(token) ? Number(token) : undefined;
}

/** 尚未结束的数字或字面量当前显示的值。 */
function pendingScalarValue(token: string): JsonValue | undefined {
	for (const [literal, value] of LITERALS) if (literal.startsWith(token)) return value;
	if (NUMBER.test(token)) return Number(token);
	const mantissa = NUMBER_WITHOUT_EXPONENT_DIGITS.exec(token);
	return mantissa === null ? undefined : Number(mantissa[1]);
}

function setSlot(container: JsonContainer, slot: Slot, value: JsonValue): void {
	if (slot.kind === "element") (container as JsonValue[])[slot.index] = value;
	else if (slot.kind === "member") setMember(container as { [key: string]: JsonValue }, slot.key, value);
}

function setMember(members: { [key: string]: JsonValue }, key: string, value: JsonValue): void {
	// 与 JSON.parse() 一致，__proto__ 必须成为自身属性，不能修改原型。
	if (key === "__proto__") {
		Object.defineProperty(members, key, { value, writable: true, enumerable: true, configurable: true });
	} else {
		members[key] = value;
	}
}
