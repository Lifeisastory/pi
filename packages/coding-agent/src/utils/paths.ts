import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve as nodeResolvePath, posix, relative, sep, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnProcessSync } from "./child-process.ts";

export interface PathInputOptions {
	/** 规范化前去除首尾空白。 */
	trim?: boolean;
	/** 是否将开头的 `~` 展开为主目录，默认为 true。 */
	expandTilde?: boolean;
	/** 展开 `~` 使用的主目录，默认为 `os.homedir()`。 */
	homeDir?: string;
}

/**
 * 沿符号链接解析真实路径。解析失败时返回原路径，避免目标尚不存在等情况导致调用方崩溃。
 */
export function canonicalizePath(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

/** 用于资源路径去重的键。合成路径保留原值，文件路径按真实路径和平台大小写规则处理。 */
export function getResourcePathKey(path: string): string {
	return path.startsWith("builtin:") || path.startsWith("<") ? path : getPathComparisonKey(canonicalizePath(path));
}

/**
 * 用于比较文件系统路径的键。先解析为绝对路径，在 Windows 上再统一大小写，
 * 因为 `c:\Users` 与 `C:\Users` 指向同一目录。NTFS 虽支持逐目录区分大小写，
 * 但在 WSL 互操作之外很少使用，此处忽略该特例（https://learn.microsoft.com/en-us/windows/wsl/case-sensitivity）。
 *
 * 该操作不访问文件系统。要让符号链接与目标相等，先调用 `canonicalizePath`。此键仅用于比较，不应用于显示或文件访问。
 */
export function getPathComparisonKey(path: string): string {
	const pathApi = getPlatformPathApi();
	const resolvedPath = pathApi.resolve(path);
	return pathApi === win32 ? resolvedPath.toLowerCase() : resolvedPath;
}

/** 按当前平台选择 `node:path` 规则。调用时再判断平台，便于测试模拟 Windows。 */
function getPlatformPathApi(): typeof win32 {
	return process.platform === "win32" ? win32 : posix;
}

/** 两个路径指向同一位置时为 true，详见 `getPathComparisonKey`。 */
export function pathsEqual(left: string, right: string): boolean {
	return getPathComparisonKey(left) === getPathComparisonKey(right);
}

/** `child` 与 `parent` 相同或位于其中时为 true，详见 `getPathComparisonKey`。 */
export function isPathWithin(parent: string, child: string): boolean {
	const parentKey = getPathComparisonKey(parent);
	const childKey = getPathComparisonKey(child);
	if (childKey === parentKey) return true;
	// 文件系统根路径（`/`、`C:\`）已经以分隔符结尾。
	const pathSep = getPlatformPathApi().sep;
	return childKey.startsWith(parentKey.endsWith(pathSep) ? parentKey : `${parentKey}${pathSep}`);
}

/** 显示时将开头的主目录替换为 `~`。相对路径保持不变。 */
export function shortenHomePath(path: string, homeDir: string = homedir()): string {
	const pathApi = getPlatformPathApi();
	if (!homeDir || !pathApi.isAbsolute(path) || !isPathWithin(homeDir, path)) return path;
	const relativePath = pathApi.relative(homeDir, path);
	return relativePath ? `~${pathApi.sep}${relativePath}` : "~";
}

export function getFileRevision(path: string): string | undefined {
	try {
		const stats = statSync(path, { bigint: true });
		return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
	} catch {
		return undefined;
	}
}

/**
 * 排除包来源（npm:、git: 等）、内置扩展（builtin:）和远程 URL 协议。裸名称、
 * 相对路径和 file: URL 视作本地路径。
 */
export function isLocalPath(value: string): boolean {
	const trimmed = value.trim();
	// 已知的非本地前缀。file: URL 属于本地路径，交给 resolvePath() 解析。
	if (
		trimmed.startsWith("npm:") ||
		trimmed.startsWith("git:") ||
		trimmed.startsWith("github:") ||
		trimmed.startsWith("http:") ||
		trimmed.startsWith("https:") ||
		trimmed.startsWith("ssh:") ||
		trimmed.startsWith("builtin:")
	) {
		return false;
	}
	return true;
}

/** 将 Git Bash、MSYS、Cygwin 和 WSL 的盘符路径转换成 Windows 原生 API 可用的格式。 */
export function normalizeWindowsShellPath(filePath: string): string {
	if (!filePath.startsWith("/") || filePath.startsWith("//") || filePath.includes("\\")) return filePath;
	const match = filePath.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
	if (!match) return filePath;
	const suffix = match[2]?.replaceAll("/", "\\");
	return `${match[1].toUpperCase()}:\\${suffix ?? ""}`;
}

export function normalizePath(input: string, options: PathInputOptions = {}): string {
	let normalized = options.trim ? input.trim() : input;
	if (process.platform === "win32") {
		normalized = normalizeWindowsShellPath(normalized);
	}

	if (options.expandTilde ?? true) {
		const home = options.homeDir ?? homedir();
		if (normalized === "~") return home;
		if (normalized.startsWith("~/") || (process.platform === "win32" && normalized.startsWith("~\\"))) {
			return join(home, normalized.slice(2));
		}
	}

	if (/^file:\/\//.test(normalized)) {
		return fileURLToPath(normalized);
	}

	return normalized;
}

export function resolvePath(input: string, baseDir: string = process.cwd(), options: PathInputOptions = {}): string {
	const normalized = normalizePath(input, options);
	const normalizedBaseDir = normalizePath(baseDir);
	return isAbsolute(normalized) ? nodeResolvePath(normalized) : nodeResolvePath(normalizedBaseDir, normalized);
}

export function getCwdRelativePath(filePath: string, cwd: string): string | undefined {
	const resolvedCwd = resolvePath(cwd);
	const resolvedPath = resolvePath(filePath, resolvedCwd);
	const relativePath = relative(resolvedCwd, resolvedPath);
	const isInsideCwd =
		relativePath === "" ||
		(relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath));

	return isInsideCwd ? relativePath || "." : undefined;
}

export function formatPathRelativeToCwdOrAbsolute(filePath: string, cwd: string): string {
	const absolutePath = resolvePath(filePath, cwd);
	return (getCwdRelativePath(absolutePath, cwd) ?? absolutePath).split(sep).join("/");
}

/** 将 Markdown 链接目标转换为终端可打开的 URL。文件路径相对于 cwd 解析，目标为空时返回 undefined。 */
export function resolveLinkUrl(href: string, cwd: string): string | undefined {
	if (/^(https?|mailto|file):/i.test(href)) return href;
	// 智能体生成的文件链接可能带行号后缀（`a.ts:12`、`a.ts#L12`），终端无法直接打开。
	const filePath = href.replace(/(:\d+(:\d+)?|#L\d+(-L?\d+)?)$/, "");
	if (!filePath) return undefined;
	const absolutePath = resolvePath(filePath, cwd);
	return existsSync(absolutePath) ? pathToFileURL(absolutePath).href : undefined;
}

export function markPathIgnoredByCloudSync(path: string): void {
	const attrs =
		process.platform === "darwin"
			? ["com.dropbox.ignored", "com.apple.fileprovider.ignore#P"]
			: process.platform === "linux"
				? ["user.com.dropbox.ignored"]
				: [];

	for (const attr of attrs) {
		if (process.platform === "darwin") {
			spawnProcessSync("xattr", ["-w", attr, "1", path], { encoding: "utf-8", stdio: "ignore" });
		} else {
			spawnProcessSync("setfattr", ["-n", attr, "-v", "1", path], { encoding: "utf-8", stdio: "ignore" });
		}
	}
}
