import { constants, lstatSync, type Stats } from "node:fs";
import { access, lstat, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { normalizePath, resolvePath } from "../../utils/paths.ts";

export async function pathExists(filePath: string): Promise<boolean> {
	try {
		await access(filePath, constants.F_OK);
		return true;
	} catch {
		return false;
	}
}

/** 只展开 `filePath` 中的 `~`，其余部分保持原样。 */
export function expandPath(filePath: string): string {
	return normalizePath(filePath);
}

/**
 * 相对于指定 cwd 原样解析路径，即 `write` 要创建的位置。支持 ~ 展开和绝对路径。
 */
export function resolveToCwd(filePath: string, cwd: string): string {
	return resolvePath(filePath, cwd);
}

/** 工具收到的路径的一种拼写及其指向的位置。 */
export interface PathCandidate {
	/** 原始路径或它的一种变体，保留输入的相对或绝对形式。 */
	readonly spelling: string;
	readonly absolutePath: string;
}

/**
 * 为需要访问现有条目的工具生成候选位置，依次尝试原始拼写、原始拼写的变体、将 Unicode 空格替换为普通空格的拼写及其变体。
 * 只改变输入路径，不改变 cwd 或主目录。`file://` URL 先解码，变换后再编码为 URL。按位置去重，原始拼写优先。
 * 真实文件名中的 U+3000、U+00A0 因此不会被误改，模型混用普通空格与 U+202F 时仍能找到文件。
 */
export function readCandidates(filePath: string, cwd: string): PathCandidate[] {
	const candidates = new Map<string, PathCandidate>();
	for (const spelling of spellings(filePath)) {
		const absolutePath = resolveToCwd(spelling, cwd);
		if (!candidates.has(absolutePath)) candidates.set(absolutePath, { spelling, absolutePath });
	}
	return [...candidates.values()];
}

/** 按尝试顺序列出 `filePath` 的拼写，原始路径优先。文件 URL 也先保留原值，再列出变体。 */
function spellings(filePath: string): string[] {
	return filePath.startsWith("file://") ? [filePath, ...urlForms(filePath)] : forms(filePath);
}

/**
 * 为文件 URL `href` 生成其他拼写。逐段变换解码后的路径，再逐段做百分号编码，确保文件名中的 `%`、`\`、`?`、
 * `#`、制表符或已编码的 `/` 不改变路径结构。主机和盘符（如 `C:`）保持原样。格式错误的 URL 不生成变体，
 * 由路径解析步骤照常报错。
 */
function urlForms(href: string): string[] {
	let url: URL;
	let names: string[][];
	try {
		url = new URL(href);
		names = url.pathname.split("/").map((name) => forms(decodeURIComponent(name)));
	} catch {
		return [];
	}
	const changed = new Set<string>();
	for (let form = 1; form < names[0].length; form++) {
		if (names.every((name) => name[form] === name[0])) continue;
		const varied = new URL(url);
		varied.pathname = names.map((name) => encodeURIComponent(name[form]).replace(/%3A/gi, ":")).join("/");
		changed.add(varied.href);
	}
	return [...changed];
}

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/**
 * 先生成 `path` 的变体，再把其中的 Unicode 空格换成普通空格生成另一组变体。每条路径都按相同顺序生成相同数量的结果，
 * 含重复项，便于对文件 URL 各路径段同步变换。调用方负责去重。
 */
function forms(path: string): string[] {
	return [...variants(path), ...variants(path.replace(UNICODE_SPACES, " "))];
}

const NARROW_NO_BREAK_SPACE = "\u202F";

/**
 * 返回 `filePath` 及 macOS 常用的文件名变体，例如截图名中 AM/PM 前的窄不换行空格、
 * 分解形式的重音字符（NFD）和弯撇号（`Capture d’écran`）。NFD 仅用于查找，不用于写入。
 */
function variants(filePath: string): string[] {
	const decomposed = filePath.normalize("NFD");
	return [
		filePath,
		filePath.replace(/ (AM|PM)\./gi, `${NARROW_NO_BREAK_SPACE}$1.`),
		decomposed,
		filePath.replace(/'/g, "\u2019"),
		decomposed.replace(/'/g, "\u2019"),
	];
}

/**
 * 探测路径是否对应一个条目。存在时返回除 `undefined` 外的结果。
 * 不存在时返回 `undefined` 或抛出错误码为 `ENOENT` 的错误。其他错误（如 `ENOTDIR`、
 * 拒绝访问或离线）均终止查找。
 */
export type PathProbe<T> = (absolutePath: string) => Promise<T | undefined> | T | undefined;

/**
 * `findExisting` 的查找结果。只有一种拼写时返回 `unchecked`，由工具自行检查。
 * 找到时 `found` 附带探测结果。所有拼写都不存在时 `missing` 返回原始路径和首次出现的缺失错误（若有）。
 * 其余失败由 `failed` 携带出错时的路径拼写。
 */
export type PathLookup<T> =
	| { readonly kind: "unchecked"; readonly candidate: PathCandidate }
	| { readonly kind: "found"; readonly candidate: PathCandidate; readonly answer: T }
	| { readonly kind: "missing"; readonly candidate: PathCandidate; readonly absence?: unknown }
	| { readonly kind: "failed"; readonly candidate: PathCandidate; readonly error: unknown };

/**
 * 按顺序逐个探测 `readCandidates` 返回的 `candidates`，选取首个由 `probe` 确认存在的条目。
 * 每次探测前后都检查 `signal`，已中止则以 "Operation aborted" 拒绝请求。
 */
export async function findExisting<T>(
	candidates: readonly PathCandidate[],
	probe: PathProbe<T>,
	signal?: AbortSignal,
): Promise<PathLookup<T>> {
	const [written] = candidates;
	if (candidates.length === 1) return { kind: "unchecked", candidate: written };
	let absence: unknown;
	for (const candidate of candidates) {
		throwIfAborted(signal);
		let answer: T | undefined;
		try {
			answer = await probe(candidate.absolutePath);
		} catch (error) {
			throwIfAborted(signal);
			if (!isAbsence(error)) return { kind: "failed", candidate, error };
			absence ??= error;
		}
		throwIfAborted(signal);
		if (answer !== undefined) return { kind: "found", candidate, answer };
	}
	return { kind: "missing", candidate: written, ...(absence === undefined ? {} : { absence }) };
}

function throwIfAborted(signal: AbortSignal | undefined): void {
	if (signal?.aborted) throw new Error("Operation aborted");
}

/**
 * 错误码为 `ENOENT` 表示路径不存在，Node 和自定义操作都使用该 `code`。
 * `ENOTDIR` 表示期望目录的位置已有普通文件，因此应停止查找。
 */
export function isAbsence(error: unknown): boolean {
	// 自定义操作可能以任意值拒绝 Promise，因此错误值的类型未知。
	return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

// 在 Windows 上，上级路径是文件时也可能报 ENOENT。此时改试其他拼写可能误改别的文件，
// 因此回退前必须检查最近的现存上级条目。
async function checkWindowsAncestors(absolutePath: string, cause: unknown): Promise<void> {
	let parent = dirname(absolutePath);
	while (true) {
		let info: Stats;
		try {
			info = await stat(parent);
		} catch (error) {
			if (!isAbsence(error)) throw error;
			const next = dirname(parent);
			if (next === parent) return;
			parent = next;
			continue;
		}
		if (info.isDirectory()) return;
		throw Object.assign(new Error(`ENOTDIR: not a directory, '${parent}'`, { cause }), { code: "ENOTDIR" });
	}
}

/**
 * 使用 `lstat` 探测本地文件系统。即使原始拼写对应目录或悬空链接，也优先采用它，再由工具说明为何无法使用。
 */
export async function localEntry(absolutePath: string): Promise<"entry" | "link"> {
	try {
		return (await lstat(absolutePath)).isSymbolicLink() ? "link" : "entry";
	} catch (error) {
		if (process.platform === "win32" && isAbsence(error)) await checkWindowsAncestors(absolutePath, error);
		throw error;
	}
}

/**
 * 用自定义 `access` 探测路径，传入 `(p) => ops.access(p)`。抛出 `ENOENT` 表示不存在。
 * 成功后工具无需再次检查。
 */
export function accessible(check: (absolutePath: string) => Promise<void>): PathProbe<"accessible"> {
	return async (absolutePath) => {
		await check(absolutePath);
		return "accessible" as const;
	};
}

/**
 * 用自定义 `exists` 探测路径，传入 `(p) => ops.exists(p)`。返回 `false` 表示不存在。
 * 成功后工具无需再次检查。
 */
export function existing(check: (absolutePath: string) => Promise<boolean> | boolean): PathProbe<"exists"> {
	return async (absolutePath) => ((await check(absolutePath)) ? "exists" : undefined);
}

/** 工具要打开的文件，或者失败原因和出错时使用的路径拼写，详见 `findFile`。 */
export type FileLookup =
	| { readonly kind: "ok"; readonly candidate: PathCandidate }
	| { readonly kind: "failed"; readonly candidate: PathCandidate; readonly error: unknown };

/**
 * 为 `read`、`edit` 和编辑预览选取 `candidates` 中首个存在的条目。
 * 本地用 `lstat` 探测（`where: "local"`），自定义操作用 `access`。若探测未使用 `access`，
 * 则再检查访问权限。失败时返回错误与对应拼写，全部拼写均不存在时返回原始路径。
 */
export async function findFile(
	candidates: readonly PathCandidate[],
	access: (absolutePath: string) => Promise<void>,
	where: "local" | "custom",
	signal?: AbortSignal,
): Promise<FileLookup> {
	const lookup = await findExisting(candidates, where === "local" ? localEntry : accessible(access), signal);
	throwIfAborted(signal);
	if (lookup.kind === "failed") return lookup;
	if (lookup.kind === "missing") return { kind: "failed", candidate: lookup.candidate, error: lookup.absence };
	if (lookup.kind === "found" && lookup.answer === "accessible") return { kind: "ok", candidate: lookup.candidate };
	try {
		// Windows 上 access() 可能对悬空链接返回成功。先确定路径拼写再检查链接目标，避免因目标不存在而另选文件。
		if (process.platform === "win32" && lookup.kind === "found" && lookup.answer === "link") {
			await stat(lookup.candidate.absolutePath);
		}
		await access(lookup.candidate.absolutePath);
		return { kind: "ok", candidate: lookup.candidate };
	} catch (error) {
		return { kind: "failed", candidate: lookup.candidate, error };
	}
}

/** 探测 `candidate` 时因路径不存在以外的原因失败，工具要报告的错误。 */
export function lookupFailure(candidate: PathCandidate, error: unknown): Error {
	const reason = error instanceof Error ? error.message : String(error);
	return new Error(`Could not check ${candidate.absolutePath}: ${reason}`, { cause: error });
}

/**
 * 取 `filePath` 在 `cwd` 下首个指向本地条目的位置（见 `readCandidates`），找不到则返回原始路径。
 * 命令行的 `@file` 参数随后自行检查文件。
 */
export function resolveReadPath(filePath: string, cwd: string): string {
	const candidates = readCandidates(filePath, cwd);
	const found = candidates.find((candidate) => {
		try {
			lstatSync(candidate.absolutePath);
			return true;
		} catch (error) {
			// 访问被拒或探测失败不代表路径不存在，由调用方自行检查并报告。
			return !isAbsence(error);
		}
	});
	return (found ?? candidates[0]).absolutePath;
}
