/** 维护线性 JSONL 会话。文件保留完整历史，模型上下文从最新压缩检查点和保留的消息重新构造。 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
	getCurrentSystemMessage,
	type ImageContent,
	type Message,
	type SystemMessage,
	type TextContent,
	type Usage,
	uuidv7,
} from "@earendil-works/pi-ai";
import { randomUUID } from "crypto";
import {
	appendFileSync,
	closeSync,
	createReadStream,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readSync,
	type Stats,
	statSync,
	writeFileSync,
} from "fs";
import { readdir, stat } from "fs/promises";
import { basename, dirname, join } from "path";
import { createInterface } from "readline";
import { StringDecoder } from "string_decoder";
import { APP_NAME, getAgentDir as getDefaultAgentDir, getSessionsDir } from "../config.ts";
import { normalizePath, pathsEqual, resolvePath } from "../utils/paths.ts";
import {
	type BashExecutionMessage,
	type CustomMessage,
	createCompactionSummaryMessage,
	createCustomMessage,
} from "./messages.ts";
export const CURRENT_SESSION_VERSION = 3;

export interface SessionHeader {
	type: "session";
	version: number;
	id: string;
	timestamp: string;
	cwd: string;
}

export interface NewSessionOptions {
	id?: string;
}

export interface SessionEntryBase {
	type: string;
	id: string;
	parentId: string | null;
	timestamp: string;
}

export interface SessionMessageEntry extends SessionEntryBase {
	type: "message";
	message: AgentMessage;
}

export interface ThinkingLevelChangeEntry extends SessionEntryBase {
	type: "thinking_level_change";
	thinkingLevel: string;
}

export interface ModelChangeEntry extends SessionEntryBase {
	type: "model_change";
	provider: string;
	modelId: string;
}

export interface UsageEntry extends SessionEntryBase {
	type: "usage";
	/** 自定义用量类别，例如 "cache_warm"。 */
	kind: string;
	provider: string;
	model: string;
	usage: Usage;
	/** 可选的用量提示补充说明，供用户阅读。 */
	note?: string;
}

export interface CompactionEntry<T = unknown> extends SessionEntryBase {
	type: "compaction";
	summary: string;
	firstKeptEntryId: string;
	tokensBefore: number;
	/** 可选的摘要详情，例如读取和修改过的文件。 */
	details?: T;
	/** 生成摘要所用的一次或多次模型请求的用量，若模型提供则记录。 */
	usage?: Usage;
	/** 由自定义钩子生成的摘要标记为 true。 */
	fromHook?: boolean;
	/** 此压缩边界上的完整提示词和工具状态。 */
	systemMessage?: SystemMessage;
}

/** SDK 持久化的元数据，不进入模型上下文。 */
export interface CustomEntry<T = unknown> extends SessionEntryBase {
	type: "custom";
	customType: string;
	data?: T;
}

/** 会话元数据记录，例如用户设置的显示名称。 */
export interface SessionInfoEntry extends SessionEntryBase {
	type: "session_info";
	name?: string;
}

/** 进入模型上下文的 SDK 消息。显示偏好和详情只保留在本地。 */
export interface CustomMessageEntry<T = unknown> extends SessionEntryBase {
	type: "custom_message";
	customType: string;
	content: string | (TextContent | ImageContent)[];
	details?: T;
	display: boolean;
}

export type SessionEntry =
	| SessionMessageEntry
	| ThinkingLevelChangeEntry
	| ModelChangeEntry
	| UsageEntry
	| CompactionEntry
	| CustomEntry
	| CustomMessageEntry
	| SessionInfoEntry;

/** 原始文件记录类型，包含文件头。 */
export type FileEntry = SessionHeader | SessionEntry;

export interface SessionContext {
	messages: AgentMessage[];
	thinkingLevel: string;
	model: { provider: string; modelId: string } | null;
}

export interface SessionInfo {
	path: string;
	id: string;
	/** 启动会话时的工作目录。旧会话使用空字符串。 */
	cwd: string;
	/** 由 session_info 记录指定的用户自定义名称。 */
	name?: string;
	created: Date;
	modified: Date;
	messageCount: number;
	firstMessage: string;
	allMessagesText: string;
}

function createSessionId(): string {
	return uuidv7();
}

export function assertValidSessionId(id: string): void {
	if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(id)) {
		throw new Error(
			"Session id must be non-empty, contain only alphanumeric characters, '-', '_', and '.', and start and end with an alphanumeric character",
		);
	}
}

/** 生成 8 位十六进制短 ID，并检查是否重复。 */
function generateId(byId: { has(id: string): boolean }): string {
	for (let i = 0; i < 100; i++) {
		const id = randomUUID().slice(0, 8);
		if (!byId.has(id)) return id;
	}
	return randomUUID();
}
/** 导出供 compaction.test.ts 使用。 */
export function parseSessionEntries(content: string): FileEntry[] {
	const entries: FileEntry[] = [];
	const lines = content.trim().split("\n");

	for (const line of lines) {
		if (!line.trim()) continue;
		try {
			const entry = JSON.parse(line) as FileEntry;
			entries.push(entry);
		} catch {
			// 跳过格式错误的行。
		}
	}

	return entries;
}

export function getLatestCompactionEntry(entries: SessionEntry[]): CompactionEntry | null {
	for (let i = entries.length - 1; i >= 0; i--) {
		if (entries[i].type === "compaction") {
			return entries[i] as CompactionEntry;
		}
	}
	return null;
}

function getSessionContextSettings(path: SessionEntry[]): Pick<SessionContext, "thinkingLevel" | "model"> {
	let thinkingLevel = "off";
	let model: { provider: string; modelId: string } | null = null;

	for (const entry of path) {
		if (entry.type === "thinking_level_change") {
			thinkingLevel = entry.thinkingLevel;
		} else if (entry.type === "model_change") {
			model = { provider: entry.provider, modelId: entry.modelId };
		} else if (entry.type === "message" && entry.message.role === "assistant") {
			model = { provider: entry.message.provider, modelId: entry.message.model };
		}
	}

	return { thinkingLevel, model };
}

/**
 * 将一条会话记录还原为模型或运行时消息。普通 custom 记录仅用于显示或保存状态，不进入上下文。
 */
export function sessionEntryToContextMessages(entry: SessionEntry): AgentMessage[] {
	if (entry.type === "message") {
		const message = entry.message;
		// 链条校验器不会验证每条消息的正文。
		if (message.role === "system" && message.content == null) return [{ ...message, content: "" }];
		if (
			(message.role === "user" || message.role === "assistant" || message.role === "toolResult") &&
			message.content == null
		) {
			return [{ ...message, content: [] }];
		}
		return [message];
	}
	if (entry.type === "custom_message") {
		return [
			createCustomMessage(entry.customType, entry.content ?? [], entry.display, entry.details, entry.timestamp),
		];
	}
	if (entry.type === "compaction") {
		const summary = createCompactionSummaryMessage(entry.summary, entry.tokensBefore, entry.timestamp);
		return entry.systemMessage ? [entry.systemMessage, summary] : [summary];
	}
	return [];
}

/** 先回放最新检查点，再按文件顺序追加尚未被摘要替代的消息。 */
export function buildContextEntries(entries: SessionEntry[]): SessionEntry[] {
	const latest = getLatestCompactionEntry(entries);
	if (!latest) return entries;
	const start = entries.findIndex((entry) => entry.id === latest.firstKeptEntryId);
	const checkpoint = entries.indexOf(latest);
	if (start < 0 || start > checkpoint) throw new Error("Invalid compaction boundary");
	const active: SessionEntry[] = [latest];
	for (let i = start; i < entries.length; i++) {
		const entry = entries[i];
		if (
			entry.type === "compaction" ||
			(i < checkpoint && entry.type === "message" && entry.message.role === "system")
		)
			continue;
		active.push(entry);
	}
	return active;
}

/** 从完整历史恢复模型和思考级别，再从当前有效的记录中重建消息。 */
export function buildSessionContext(entries: SessionEntry[]): SessionContext {
	return {
		...getSessionContextSettings(entries),
		messages: buildContextEntries(entries).flatMap(sessionEntryToContextMessages),
	};
}

const supportedEntries = new Set<SessionEntry["type"]>([
	"message",
	"thinking_level_change",
	"model_change",
	"usage",
	"custom",
	"custom_message",
	"session_info",
	"compaction",
]);

/** v3 用 parentId 校验记录是否连续。不能把树形历史展平，也不能改写旧文件。 */
function validateSession(entries: FileEntry[]): Map<string, SessionEntry> {
	const index = new Map<string, SessionEntry>();
	let previous: string | null = null;
	for (const [position, entry] of entries.entries()) {
		if (entry.type === "session") {
			if (position !== 0 || entry.version !== CURRENT_SESSION_VERSION)
				throw new Error("Only linear v3 sessions are supported");
			continue;
		}
		if (!supportedEntries.has(entry.type)) throw new Error(`Unsupported entry in linear v3 session: ${entry.type}`);
		if (typeof entry.id !== "string" || !entry.id || index.has(entry.id) || entry.parentId !== previous)
			throw new Error("Cannot resume a branched or broken session. Expected a linear v3 history.");
		if (entry.type === "compaction" && entry.firstKeptEntryId !== entry.id && !index.has(entry.firstKeptEntryId))
			throw new Error("Invalid compaction boundary");
		index.set(entry.id, entry);
		previous = entry.id;
	}
	return index;
}
/**
 * 将 cwd 编码成安全的目录名，计算它在 ~/.pi/agent/sessions/ 下的默认会话目录。
 */
function getDefaultSessionDirPath(cwd: string, agentDir: string = getDefaultAgentDir()): string {
	const resolvedCwd = resolvePath(cwd);
	const resolvedAgentDir = resolvePath(agentDir);
	const safePath = `--${resolvedCwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
	return join(resolvedAgentDir, "sessions", safePath);
}

export function getDefaultSessionDir(cwd: string, agentDir: string = getDefaultAgentDir()): string {
	const sessionDir = getDefaultSessionDirPath(cwd, agentDir);
	if (!existsSync(sessionDir)) {
		mkdirSync(sessionDir, { recursive: true });
	}
	return sessionDir;
}

const SESSION_READ_BUFFER_SIZE = 1024 * 1024;
const SESSION_HEADER_READ_BUFFER_SIZE = 4096;
/** 限制同步查找文件头时读取的数据量，同时为较长的 cwd 和自定义元数据字段预留空间。 */
const MAX_SESSION_HEADER_SCAN_BYTES = 1024 * 1024;

class SessionHeaderScanLimitError extends Error {
	constructor(filePath: string) {
		super(`Session header exceeds ${MAX_SESSION_HEADER_SCAN_BYTES}-byte scan limit: ${filePath}`);
		this.name = "SessionHeaderScanLimitError";
	}
}

function parseSessionEntryLine(line: string): FileEntry | null {
	if (!line.trim()) return null;
	try {
		return JSON.parse(line) as FileEntry;
	} catch {
		// 跳过格式错误的行。
		return null;
	}
}

/** 导出供测试使用。 */
export function loadEntriesFromFile(filePath: string): FileEntry[] {
	const resolvedFilePath = normalizePath(filePath);
	if (!existsSync(resolvedFilePath)) return [];

	const entries: FileEntry[] = [];
	let pending = "";
	const fd = openSync(resolvedFilePath, "r");
	try {
		const decoder = new StringDecoder("utf8");
		const buffer = Buffer.allocUnsafe(SESSION_READ_BUFFER_SIZE);

		while (true) {
			const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
			if (bytesRead === 0) break;

			const text = decoder.write(buffer.subarray(0, bytesRead));
			// 每次只扫描新读入的文本，避免反复扫描长度超过读取缓冲区的行。
			let lineStart = 0;
			let newlineIndex = text.indexOf("\n", lineStart);
			while (newlineIndex !== -1) {
				const entry = parseSessionEntryLine(pending + text.slice(lineStart, newlineIndex));
				if (entry) entries.push(entry);
				pending = "";
				lineStart = newlineIndex + 1;
				newlineIndex = text.indexOf("\n", lineStart);
			}
			pending += text.slice(lineStart);
		}

		pending += decoder.end();
		const finalEntry = parseSessionEntryLine(pending);
		if (finalEntry) entries.push(finalEntry);
	} finally {
		closeSync(fd);
	}

	if (entries.length === 0) return entries;
	const header = entries[0];
	if (header.type !== "session" || typeof (header as { id?: unknown }).id !== "string") {
		return [];
	}

	return entries;
}

/**
 * 逐个物理行查找首条可解析的会话记录。与 loadEntriesFromFile() 一致，跳过空行和格式错误的行。
 * 返回 undefined 表示继续扫描，null 表示已解析的记录并非文件头，否则返回文件头。
 */
function parseSessionHeaderCandidate(line: string): SessionHeader | null | undefined {
	if (!line.trim()) return undefined;
	const entry = parseSessionEntryLine(line);
	if (!entry) return undefined;
	if (entry.type !== "session" || typeof (entry as { id?: unknown }).id !== "string") return null;
	return entry;
}

function readSessionHeader(filePath: string): SessionHeader | null {
	const fd = openSync(filePath, "r");
	try {
		const decoder = new StringDecoder("utf8");
		const buffer = Buffer.allocUnsafe(SESSION_HEADER_READ_BUFFER_SIZE);
		const lineChunks: string[] = [];
		let scannedBytes = 0;

		while (scannedBytes < MAX_SESSION_HEADER_SCAN_BYTES) {
			const readLength = Math.min(buffer.length, MAX_SESSION_HEADER_SCAN_BYTES - scannedBytes);
			const bytesRead = readSync(fd, buffer, 0, readLength, null);
			if (bytesRead === 0) {
				lineChunks.push(decoder.end());
				return parseSessionHeaderCandidate(lineChunks.join("")) ?? null;
			}
			scannedBytes += bytesRead;

			const chunk = decoder.write(buffer.subarray(0, bytesRead));
			let lineStart = 0;
			let newlineIndex = chunk.indexOf("\n", lineStart);
			while (newlineIndex !== -1) {
				lineChunks.push(chunk.slice(lineStart, newlineIndex));
				const header = parseSessionHeaderCandidate(lineChunks.join(""));
				if (header !== undefined) return header;
				lineChunks.length = 0;
				lineStart = newlineIndex + 1;
				newlineIndex = chunk.indexOf("\n", lineStart);
			}
			lineChunks.push(chunk.slice(lineStart));
		}

		// 若末尾没有换行且文件头恰好占满扫描限额，再检查是否已到文件末尾。多出任何一个字节都算超限。
		const probe = Buffer.allocUnsafe(1);
		if (readSync(fd, probe, 0, probe.length, null) === 0) {
			lineChunks.push(decoder.end());
			return parseSessionHeaderCandidate(lineChunks.join("")) ?? null;
		}
		throw new SessionHeaderScanLimitError(filePath);
	} finally {
		closeSync(fd);
	}
}

function readSessionHeaderForDiscovery(filePath: string): SessionHeader | null {
	try {
		return readSessionHeader(filePath);
	} catch {
		// 发现会话时跳过无法读取或文件头过大的文件，单个损坏文件不能妨碍查找其他会话。
		return null;
	}
}

function getSessionHeaderCwd(header: SessionHeader): string | undefined {
	const cwd = (header as { cwd?: unknown }).cwd;
	return typeof cwd === "string" ? cwd : undefined;
}

function sessionCwdMatches(cwd: string | undefined, resolvedCwd: string): boolean {
	return cwd !== undefined && cwd !== "" && pathsEqual(resolvePath(cwd), resolvedCwd);
}

/** 导出供测试使用。 */
export function findMostRecentSession(sessionDir: string, cwd?: string): string | null {
	const resolvedSessionDir = normalizePath(sessionDir);
	const resolvedCwd = cwd ? resolvePath(cwd) : undefined;
	try {
		const files = readdirSync(resolvedSessionDir)
			.filter((file) => file.endsWith(".jsonl"))
			.map((file) => join(resolvedSessionDir, file))
			.map((path) => ({ path, mtime: statSync(path).mtimeMs }))
			.sort((a, b) => b.mtime - a.mtime);

		for (const { path } of files) {
			const header = readSessionHeaderForDiscovery(path);
			if (header && (!resolvedCwd || sessionCwdMatches(getSessionHeaderCwd(header), resolvedCwd))) return path;
		}
		return null;
	} catch {
		// 目录访问失败或读取文件状态时发生竞态，无法确定最近的会话。
		return null;
	}
}

function isMessageWithContent(message: AgentMessage): message is Message {
	return typeof (message as Message).role === "string" && "content" in message;
}

function extractTextContent(message: Message): string {
	const content = message.content;
	if (typeof content === "string") {
		return content;
	}
	return content
		.filter((block): block is TextContent => block.type === "text")
		.map((block) => block.text)
		.join(" ");
}

function getMessageActivityTime(entry: SessionMessageEntry): number | undefined {
	const message = entry.message;
	if (!isMessageWithContent(message)) return undefined;
	if (message.role !== "user" && message.role !== "assistant") return undefined;

	const msgTimestamp = (message as { timestamp?: number }).timestamp;
	if (typeof msgTimestamp === "number") {
		return msgTimestamp;
	}

	const t = new Date(entry.timestamp).getTime();
	return Number.isNaN(t) ? undefined : t;
}

async function buildSessionInfo(
	filePath: string,
	signal?: AbortSignal,
	fileStats?: Stats,
): Promise<SessionInfo | null> {
	try {
		const stats = fileStats ?? (await stat(filePath));
		let header: SessionHeader | null = null;
		let messageCount = 0;
		let firstMessage = "";
		const allMessages: string[] = [];
		let name: string | undefined;
		let lastActivityTime: number | undefined;

		// 不要把中止信号直接传给流。提前退出循环后，readline 不再监听流错误，
		// 此后中止可能销毁流并发出无人处理的 'error'（#11956）。改由循环检查信号，停止读取时销毁流并关闭文件。
		const stream = createReadStream(filePath, { encoding: "utf8" });
		try {
			const rl = createInterface({ input: stream, crlfDelay: Infinity });
			for await (const line of rl) {
				signal?.throwIfAborted();
				const entry = parseSessionEntryLine(line);
				if (!entry) continue;

				if (!header) {
					if (entry.type !== "session") return null;
					header = entry;
					continue;
				}

				// 提取最新会话名称，包括显式清空名称的记录。
				if (entry.type === "session_info") {
					name = entry.name?.trim() || undefined;
				}

				if (entry.type !== "message") continue;
				messageCount++;

				const activityTime = getMessageActivityTime(entry);
				if (typeof activityTime === "number") {
					lastActivityTime = Math.max(lastActivityTime ?? 0, activityTime);
				}

				const message = entry.message;
				if (!isMessageWithContent(message)) continue;
				if (message.role !== "user" && message.role !== "assistant") continue;

				const textContent = extractTextContent(message);
				if (!textContent) continue;

				allMessages.push(textContent);
				if (!firstMessage && message.role === "user") {
					firstMessage = textContent;
				}
			}
		} finally {
			stream.destroy();
		}
		// 读完最后一行后，readline 等待文件结束时也可能收到中止信号。
		signal?.throwIfAborted();

		if (!header) return null;

		const cwd = typeof header.cwd === "string" ? header.cwd : "";
		const headerTime = typeof header.timestamp === "string" ? new Date(header.timestamp).getTime() : NaN;
		const modified =
			typeof lastActivityTime === "number" && lastActivityTime > 0
				? new Date(lastActivityTime)
				: !Number.isNaN(headerTime)
					? new Date(headerTime)
					: stats.mtime;

		return {
			path: filePath,
			id: header.id,
			cwd,
			name,
			created: new Date(header.timestamp),
			modified,
			messageCount,
			firstMessage: firstMessage || "(no messages)",
			allMessagesText: allMessages.join(" "),
		};
	} catch {
		signal?.throwIfAborted();
		return null;
	}
}

export type SessionListProgress = (
	loaded: number,
	total: number,
	/** 目前已加载的会话，按活动时间排序。定期报告进度时提供。 */
	partialSessions?: readonly SessionInfo[],
) => void;

const MAX_CONCURRENT_SESSION_INFO_LOADS = 10;
const MAX_CONCURRENT_SESSION_DISCOVERY_LOADS = 64;
const CURRENT_SESSION_LIST_PUBLISH_INTERVAL = 10;
const ALL_SESSION_LIST_PUBLISH_INTERVAL = 100;

interface SessionFileCandidate {
	path: string;
	stats?: Stats;
}

async function mapWithConcurrency<T, R>(
	items: T[],
	limit: number,
	map: (item: T, index: number) => Promise<R>,
	signal?: AbortSignal,
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let nextIndex = 0;
	const worker = async (): Promise<void> => {
		while (nextIndex < items.length) {
			signal?.throwIfAborted();
			const index = nextIndex++;
			results[index] = await map(items[index]!, index);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
	return results;
}

function sortSessionInfos(sessions: SessionInfo[]): SessionInfo[] {
	return sessions.sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

function buildSessionInfosWithConcurrency(
	files: SessionFileCandidate[],
	onLoaded: (info: SessionInfo | null, index: number) => void,
	signal?: AbortSignal,
): Promise<(SessionInfo | null)[]> {
	return mapWithConcurrency(
		files,
		MAX_CONCURRENT_SESSION_INFO_LOADS,
		async (file, index) => {
			const info = await buildSessionInfo(file.path, signal, file.stats);
			onLoaded(info, index);
			return info;
		},
		signal,
	);
}

async function listSessionsFromDir(
	dir: string,
	onProgress?: SessionListProgress,
	signal?: AbortSignal,
): Promise<SessionInfo[]> {
	signal?.throwIfAborted();
	if (!existsSync(dir)) return [];

	try {
		const dirEntries = await readdir(dir);
		const files = dirEntries
			.filter((file) => file.endsWith(".jsonl"))
			.sort((a, b) => b.localeCompare(a))
			.map((file) => ({ path: join(dir, file) }));
		const total = files.length;
		const partialSessions: SessionInfo[] = [];
		let loaded = 0;
		const results = await buildSessionInfosWithConcurrency(
			files,
			(info) => {
				loaded++;
				if (info) partialSessions.push(info);
				const publishPartial =
					loaded === 1 || loaded % CURRENT_SESSION_LIST_PUBLISH_INTERVAL === 0 || loaded === files.length;
				onProgress?.(loaded, total, publishPartial ? sortSessionInfos([...partialSessions]) : undefined);
			},
			signal,
		);
		return results.filter((info): info is SessionInfo => info !== null);
	} catch {
		signal?.throwIfAborted();
		return [];
	}
}

/** 只追加写入的 v3 JSONL 会话，按时间顺序维护一条连续历史。 */
export class SessionManager {
	private sessionId: string = "";
	private sessionFile: string | undefined;
	private sessionDir: string;
	private customSessionDir: string | undefined;
	private cwd: string;
	private persist: boolean;
	private flushed: boolean = false;
	private fileEntries: FileEntry[] = [];
	/** 缓存上次 getSessionName() 的结果及其覆盖的记录范围，详见该方法。 */
	private sessionNameCache?: { entries: FileEntry[]; length: number; name: string | undefined };
	private byId: Map<string, SessionEntry> = new Map();
	private checkSeparator = false;
	private get lastId(): string | null {
		const entry = this.fileEntries.at(-1);
		return entry && entry.type !== "session" ? entry.id : null;
	}
	/**
	 * @param customSessionDir 自定义会话目录。传入 undefined 时使用 cwd 的默认目录。首次写入会话文件时才创建目录。
	 */
	private constructor(
		cwd: string,
		customSessionDir: string | undefined,
		sessionFile: string | undefined,
		persist: boolean,
		newSessionOptions?: NewSessionOptions,
		preloadedFileEntries?: FileEntry[],
	) {
		this.cwd = resolvePath(cwd);
		const defaultSessionDir = getDefaultSessionDirPath(this.cwd);
		// 与 list() 和 continueRecent() 一致，显式传入 cwd 的默认目录仍视为使用默认存储。
		this.customSessionDir =
			customSessionDir && !pathsEqual(customSessionDir, defaultSessionDir)
				? normalizePath(customSessionDir)
				: undefined;
		this.sessionDir = persist ? (this.customSessionDir ?? defaultSessionDir) : "";
		this.persist = persist;

		if (sessionFile) {
			this._setSessionFile(sessionFile, preloadedFileEntries);
		} else if (preloadedFileEntries?.length) {
			this._loadEntries(preloadedFileEntries, newSessionOptions);
		} else {
			this.newSession(newSessionOptions);
		}
	}

	setSessionFile(sessionFile: string): void {
		this._setSessionFile(sessionFile);
	}

	private _setSessionFile(sessionFile: string, preloadedFileEntries?: FileEntry[]): void {
		const path = resolvePath(sessionFile);
		if (!existsSync(path)) {
			this.newSession();
			this.sessionFile = path;
			return;
		}
		const entries = preloadedFileEntries ?? loadEntriesFromFile(path);
		if (!entries.length) {
			if (statSync(path).size > 0) throw new Error(`Session file is not a valid ${APP_NAME} session: ${path}`);
			this.newSession();
			this.sessionFile = path;
			this._rewriteFile();
		} else {
			// 验证新历史通过后才切换活动文件路径。
			this._loadEntries(entries);
			this.sessionFile = path;
			this.checkSeparator = true;
		}
		this.flushed = true;
	}

	newSession(options?: NewSessionOptions): string | undefined {
		if (options?.id !== undefined) {
			assertValidSessionId(options.id);
		}
		this.sessionId = options?.id ?? createSessionId();
		const timestamp = new Date().toISOString();
		const header: SessionHeader = {
			type: "session",
			version: CURRENT_SESSION_VERSION,
			id: this.sessionId,
			timestamp,
			cwd: this.cwd,
		};
		this.fileEntries = [header];
		this.byId.clear();
		this.flushed = false;

		this.checkSeparator = false;
		if (this.persist) {
			const fileTimestamp = timestamp.replace(/[:.]/g, "-");
			this.sessionFile = join(this.getSessionDir(), `${fileTimestamp}_${this.sessionId}.jsonl`);
		}
		return this.sessionFile;
	}

	private _loadEntries(entries: FileEntry[], options?: NewSessionOptions): void {
		const index = validateSession(entries);
		const header = entries[0];
		if (header?.type === "session") {
			this.fileEntries = entries.slice();
			this.sessionId = header.id;
		} else {
			this.newSession(options);
			this.fileEntries = this.fileEntries.concat(entries);
		}
		this.byId = index;
	}
	private _rewriteFile(): void {
		if (!this.persist || !this.sessionFile) return;
		mkdirSync(dirname(this.sessionFile), { recursive: true });
		const fd = openSync(this.sessionFile, "w");
		try {
			for (const entry of this.fileEntries) {
				writeFileSync(fd, `${JSON.stringify(entry)}\n`);
			}
		} finally {
			closeSync(fd);
		}
	}

	isPersisted(): boolean {
		return this.persist;
	}

	getCwd(): string {
		return this.cwd;
	}

	/** 新会话文件的存放位置，即自定义目录或 cwd 的默认目录。 */
	getSessionDir(): string {
		return this.sessionDir;
	}

	/** 自定义会话目录（由参数、环境变量或设置提供）。使用 cwd 默认目录时为 undefined。 */
	getCustomSessionDir(): string | undefined {
		return this.customSessionDir;
	}

	/** 会话使用 cwd 的默认目录时为 true。 */
	usesDefaultSessionDir(): boolean {
		return this.customSessionDir === undefined;
	}

	getSessionId(): string {
		return this.sessionId;
	}

	getSessionFile(): string | undefined {
		return this.sessionFile;
	}

	/**
	 * 只有会话含有用户或助手消息时才创建文件。模型、思考级别、系统提示词等初始设置暂存在内存中，打开 Pi 后直接退出不会留下空文件。
	 * 第一条用户消息到达时就落盘，即使首轮未能完成也能保留原始请求（#10000）。
	 */
	private _hasConversation(): boolean {
		return this.fileEntries.some(
			(e) => e.type === "message" && (e.message.role === "user" || e.message.role === "assistant"),
		);
	}

	_persist(entry: SessionEntry): void {
		if (!this.persist || !this.sessionFile) return;

		if (!this.flushed) {
			if (!this._hasConversation()) return;
			mkdirSync(dirname(this.sessionFile), { recursive: true });
			const fd = openSync(this.sessionFile, "wx");
			try {
				for (const e of this.fileEntries) {
					writeFileSync(fd, `${JSON.stringify(e)}\n`);
				}
			} finally {
				closeSync(fd);
			}
			this.flushed = true;
		} else {
			let separator = "";
			if (this.checkSeparator) {
				const fd = openSync(this.sessionFile, "r");
				try {
					const size = statSync(this.sessionFile).size;
					const byte = Buffer.alloc(1);
					if (size && readSync(fd, byte, 0, 1, size - 1) && byte[0] !== 10) separator = "\n";
				} finally {
					closeSync(fd);
				}
			}
			appendFileSync(this.sessionFile, `${separator}${JSON.stringify(entry)}\n`);
			this.checkSeparator = false;
		}
	}

	private _appendEntry(entry: SessionEntry): void {
		this.fileEntries.push(entry);
		this.byId.set(entry.id, entry);
		try {
			this._persist(entry);
		} catch (error) {
			// 保持内存与文件一致。写入失败的记录不能成为后续记录的父节点，否则文件会引用不存在的父记录。
			this.fileEntries.pop();
			// 否则后续追加到相同长度时，可能误以为缓存的会话名称仍覆盖全部记录。
			this.sessionNameCache = undefined;
			this.byId.delete(entry.id);
			throw error;
		}
	}

	appendMessage(message: Message | CustomMessage | BashExecutionMessage): string {
		const entry: SessionMessageEntry = {
			type: "message",
			id: generateId(this.byId),
			parentId: this.lastId,
			timestamp: new Date().toISOString(),
			message,
		};
		this._appendEntry(entry);
		return entry.id;
	}

	/** 追加思考级别变更，返回记录 ID。 */
	appendThinkingLevelChange(thinkingLevel: string): string {
		const entry: ThinkingLevelChangeEntry = {
			type: "thinking_level_change",
			id: generateId(this.byId),
			parentId: this.lastId,
			timestamp: new Date().toISOString(),
			thinkingLevel,
		};
		this._appendEntry(entry);
		return entry.id;
	}

	/** 追加模型变更，返回记录 ID。 */
	appendModelChange(provider: string, modelId: string): string {
		const entry: ModelChangeEntry = {
			type: "model_change",
			id: generateId(this.byId),
			parentId: this.lastId,
			timestamp: new Date().toISOString(),
			provider,
			modelId,
		};
		this._appendEntry(entry);
		return entry.id;
	}

	/** 追加按模型归属的用量并返回该记录。此记录不进入模型上下文。 */
	appendUsage(kind: string, provider: string, model: string, usage: Usage, note?: string): UsageEntry {
		const entry: UsageEntry = {
			type: "usage",
			id: generateId(this.byId),
			parentId: this.lastId,
			timestamp: new Date().toISOString(),
			kind,
			provider,
			model,
			usage,
			...(note ? { note } : {}),
		};
		this._appendEntry(entry);
		return entry;
	}

	/** 追加压缩摘要，返回记录 ID。 */
	appendCompaction<T = unknown>(
		summary: string,
		firstKeptEntryId: string | null,
		tokensBefore: number,
		details?: T,
		fromHook?: boolean,
		usage?: Usage,
	): string {
		const timestamp = new Date().toISOString();
		if (firstKeptEntryId !== null && !this.byId.has(firstKeptEntryId)) throw new Error("Invalid compaction boundary");
		const systemMessage = getCurrentSystemMessage(this.buildSessionContext().messages);
		const id = generateId(this.byId);
		const entry: CompactionEntry<T> = {
			type: "compaction",
			id,
			parentId: this.lastId,
			timestamp,
			summary,
			firstKeptEntryId: firstKeptEntryId ?? id,
			tokensBefore,
			details,
			usage,
			fromHook,
			...(systemMessage ? { systemMessage: { ...systemMessage, timestamp: new Date(timestamp).getTime() } } : {}),
		};
		this._appendEntry(entry);
		return entry.id;
	}

	/** 追加自定义记录，返回记录 ID。 */
	appendCustomEntry(customType: string, data?: unknown): string {
		const entry: CustomEntry = {
			type: "custom",
			customType,
			data,
			id: generateId(this.byId),
			parentId: this.lastId,
			timestamp: new Date().toISOString(),
		};
		this._appendEntry(entry);
		return entry.id;
	}

	/** 追加会话信息（例如显示名称），返回记录 ID。 */
	appendSessionInfo(name: string): string {
		const sanitizedName = name.replace(/[\r\n]+/g, " ").trim();
		const entry: SessionInfoEntry = {
			type: "session_info",
			id: generateId(this.byId),
			parentId: this.lastId,
			timestamp: new Date().toISOString(),
			name: sanitizedName,
		};
		this._appendEntry(entry);
		return entry.id;
	}

	/** 从最新的 session_info 记录中读取会话名称，若有则返回。 */
	getSessionName(): string | undefined {
		// 状态栏可能每帧都查询名称。未命名会话没有 session_info，反向查找每次都会遍历全部记录。数组只会追加、
		// 写入失败后弹出末项，或被整体替换。因此连同数组引用和长度一起缓存结果，只扫描新增记录。
		const entries = this.fileEntries;
		const cached = this.sessionNameCache;
		const from = cached?.entries === entries && cached.length <= entries.length ? cached.length : 0;
		let name = from > 0 ? cached!.name : undefined;
		// 从后向前查找，以最新的 session_info 为准。空名称表示显式清除标题。
		for (let i = entries.length - 1; i >= from; i--) {
			const entry = entries[i];
			if (entry.type === "session_info") {
				name = entry.name?.trim() || undefined;
				break;
			}
		}
		this.sessionNameCache = { entries, length: entries.length, name };
		return name;
	}

	/**
	 * 追加参与模型上下文的自定义消息。
	 * @param customType 重载时用于过滤的标识符
	 * @param content 消息内容，可以是字符串或由 TextContent、ImageContent 组成的数组
	 * @param display SDK 调用方使用的显示偏好
	 * @param details 不发送给模型的可选元数据
	 * @returns 记录 ID
	 */
	appendCustomMessageEntry<T = unknown>(
		customType: string,
		content: string | (TextContent | ImageContent)[],
		display: boolean,
		details?: T,
	): string {
		const entry: CustomMessageEntry<T> = {
			type: "custom_message",
			customType,
			content,
			display,
			details,
			id: generateId(this.byId),
			parentId: this.lastId,
			timestamp: new Date().toISOString(),
		};
		this._appendEntry(entry);
		return entry.id;
	}

	getEntry(id: string): SessionEntry | undefined {
		return this.byId.get(id);
	}

	buildContextEntries(): SessionEntry[] {
		return buildContextEntries(this.getEntries());
	}
	buildSessionContext(): SessionContext {
		return buildSessionContext(this.getEntries());
	}
	/**
	 * 获取会话文件头。
	 */
	getHeader(): SessionHeader | null {
		const h = this.fileEntries.find((e) => e.type === "session");
		return h ? (h as SessionHeader) : null;
	}

	/** 获取不含文件头的记录数量，省去 `getEntries()` 的数组复制。 */
	getEntryCount(): number {
		return this.byId.size;
	}

	getEntries(): SessionEntry[] {
		return this.fileEntries.filter((e): e is SessionEntry => e.type !== "session");
	}

	/**
	 * 新建会话。
	 * @param cwd 工作目录，写入会话文件头
	 * @param sessionDir 可选的会话目录，默认为 ~/.pi/agent/sessions/<encoded-cwd>/
	 */
	static create(cwd: string, sessionDir?: string, options?: NewSessionOptions): SessionManager {
		return new SessionManager(cwd, sessionDir, undefined, true, options);
	}

	/**
	 * 打开指定的会话文件。
	 * @param path 会话文件路径
	 * @param sessionDir 新会话的可选存储目录。省略时按会话的 cwd 选择 ~/.pi/agent/sessions/<encoded-cwd>/，与当前文件所在位置无关。
	 * @param cwdOverride 可选的工作目录，用于覆盖文件头中的 cwd
	 */
	static open(path: string, sessionDir?: string, cwdOverride?: string): SessionManager {
		const resolvedPath = resolvePath(path);
		let header: SessionHeader | null = null;
		let preloadedFileEntries: FileEntry[] | undefined;
		if (cwdOverride === undefined && existsSync(resolvedPath)) {
			try {
				header = readSessionHeader(resolvedPath);
			} catch (error) {
				if (!(error instanceof SessionHeaderScanLimitError)) throw error;
				// 有限扫描仅用于加快会话发现。对于文件头或前缀很大的旧文件，以完整加载结果为准。
				preloadedFileEntries = loadEntriesFromFile(resolvedPath);
				const firstEntry = preloadedFileEntries[0];
				header = firstEntry?.type === "session" ? firstEntry : null;
			}
		}
		const cwd = cwdOverride ?? (header ? getSessionHeaderCwd(header) : undefined) ?? process.cwd();
		return new SessionManager(cwd, sessionDir, resolvedPath, true, undefined, preloadedFileEntries);
	}

	/**
	 * 继续最近一次会话，找不到时新建会话。
	 * @param cwd 工作目录
	 * @param sessionDir 可选的会话目录，默认为 ~/.pi/agent/sessions/<encoded-cwd>/
	 */
	static continueRecent(cwd: string, sessionDir?: string): SessionManager {
		const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(cwd);
		const filterCwd = sessionDir !== undefined && !pathsEqual(dir, getDefaultSessionDirPath(cwd));
		const mostRecent = findMostRecentSession(dir, filterCwd ? cwd : undefined);
		if (mostRecent) {
			return new SessionManager(cwd, sessionDir, mostRecent, true);
		}
		return new SessionManager(cwd, sessionDir, undefined, true);
	}

	/** 创建不会写入文件的内存会话，也可用文件系统之外保存的记录初始化。 */
	static inMemory(cwd: string = process.cwd(), options?: NewSessionOptions, entries?: FileEntry[]): SessionManager {
		return new SessionManager(cwd, undefined, undefined, false, options, entries);
	}

	/**
	 * 按完整会话 ID 查找，不加载对话正文。
	 * @param cwd 用于推导默认会话目录的工作目录
	 * @param id 完整会话 ID
	 * @param sessionDir 可选的会话目录，默认为 ~/.pi/agent/sessions/<encoded-cwd>/
	 */
	static findById(cwd: string, id: string, sessionDir?: string): string | undefined {
		const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(cwd);
		const filterCwd = sessionDir !== undefined && !pathsEqual(dir, getDefaultSessionDirPath(cwd));
		const resolvedCwd = resolvePath(cwd);

		try {
			for (const file of readdirSync(dir)) {
				if (!file.endsWith(".jsonl")) continue;
				const path = join(dir, file);
				const header = readSessionHeaderForDiscovery(path);
				if (header?.id !== id) continue;
				if (filterCwd && !sessionCwdMatches(getSessionHeaderCwd(header), resolvedCwd)) continue;
				return path;
			}
		} catch {
			// 与 list() 一样，按 ID 查找时尽量跳过不可读的文件。
		}
		return undefined;
	}

	/**
	 * 列出指定工作目录的全部会话。
	 * @param cwd 用于推导默认会话目录的工作目录
	 * @param sessionDir 可选的会话目录，默认为 ~/.pi/agent/sessions/<encoded-cwd>/
	 * @param onProgress 可选的进度回调，接收已加载数量和总数
	 */
	static async list(
		cwd: string,
		sessionDir?: string,
		onProgress?: SessionListProgress,
		signal?: AbortSignal,
	): Promise<SessionInfo[]> {
		const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(cwd);
		const filterCwd = sessionDir !== undefined && !pathsEqual(dir, getDefaultSessionDirPath(cwd));
		const resolvedCwd = resolvePath(cwd);
		const includeSession = (session: SessionInfo) => !filterCwd || sessionCwdMatches(session.cwd, resolvedCwd);
		const progress: SessionListProgress | undefined = onProgress
			? (loaded, total, partialSessions) => onProgress(loaded, total, partialSessions?.filter(includeSession))
			: undefined;
		const sessions = (await listSessionsFromDir(dir, progress, signal)).filter(includeSession);
		return sortSessionInfos(sessions);
	}

	/**
	 * 列出所有项目目录的会话。
	 * @param onProgress 可选的进度回调，接收已加载数量和总数
	 */
	static async listAll(onProgress?: SessionListProgress, signal?: AbortSignal): Promise<SessionInfo[]>;
	static async listAll(
		sessionDir?: string,
		onProgress?: SessionListProgress,
		signal?: AbortSignal,
	): Promise<SessionInfo[]>;
	static async listAll(
		sessionDirOrOnProgress?: string | SessionListProgress,
		onProgressOrSignal?: SessionListProgress | AbortSignal,
		signal?: AbortSignal,
	): Promise<SessionInfo[]> {
		const customSessionDir =
			typeof sessionDirOrOnProgress === "string" ? normalizePath(sessionDirOrOnProgress) : undefined;
		const progress =
			typeof sessionDirOrOnProgress === "function"
				? sessionDirOrOnProgress
				: typeof onProgressOrSignal === "function"
					? onProgressOrSignal
					: undefined;
		const abortSignal =
			typeof sessionDirOrOnProgress === "string" || typeof onProgressOrSignal === "function"
				? signal
				: (onProgressOrSignal ?? signal);
		abortSignal?.throwIfAborted();
		if (customSessionDir) {
			return sortSessionInfos(await listSessionsFromDir(customSessionDir, progress, abortSignal));
		}

		const sessionsDir = getSessionsDir();

		try {
			if (!existsSync(sessionsDir)) return [];
			const entries = await readdir(sessionsDir, { withFileTypes: true });
			const dirs = entries
				.filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
				.map((entry) => join(sessionsDir, entry.name));

			const dirFiles = await mapWithConcurrency(
				dirs,
				MAX_CONCURRENT_SESSION_DISCOVERY_LOADS,
				async (dir) => {
					try {
						return (await readdir(dir)).filter((file) => file.endsWith(".jsonl")).map((file) => join(dir, file));
					} catch {
						return [];
					}
				},
				abortSignal,
			);
			const allFiles = dirFiles.flat();
			const candidates = await mapWithConcurrency(
				allFiles,
				MAX_CONCURRENT_SESSION_DISCOVERY_LOADS,
				async (path): Promise<SessionFileCandidate> => {
					try {
						return { path, stats: await stat(path) };
					} catch {
						return { path };
					}
				},
				abortSignal,
			);
			candidates.sort(
				(a, b) =>
					(b.stats?.mtimeMs ?? Number.NEGATIVE_INFINITY) - (a.stats?.mtimeMs ?? Number.NEGATIVE_INFINITY) ||
					basename(b.path).localeCompare(basename(a.path)),
			);

			const totalFiles = candidates.length;
			let loaded = 0;
			let firstCandidateLoaded = false;
			const partialSessions: SessionInfo[] = [];
			const results = await buildSessionInfosWithConcurrency(
				candidates,
				(info, index) => {
					loaded++;
					if (index === 0) firstCandidateLoaded = true;
					if (info) partialSessions.push(info);
					const publishPartial =
						firstCandidateLoaded &&
						(index === 0 || loaded % ALL_SESSION_LIST_PUBLISH_INTERVAL === 0 || loaded === totalFiles);
					progress?.(loaded, totalFiles, publishPartial ? sortSessionInfos([...partialSessions]) : undefined);
				},
				abortSignal,
			);

			return sortSessionInfos(results.filter((info): info is SessionInfo => info !== null));
		} catch {
			abortSignal?.throwIfAborted();
			return [];
		}
	}
}
