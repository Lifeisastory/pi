import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import chalk from "chalk";
import { canonicalizePath, getResourcePathKey, isPathWithin, pathsEqual, resolvePath } from "../utils/paths.ts";
import { stripBom } from "../utils/text.ts";

/**
 * 从 cwd 逐级向上查找 Git 元数据。兼容普通仓库（.git 为目录）和工作树（.git 为文件）。
 */
function findGitPaths(cwd: string): { repoDir: string; commonGitDir: string } | null {
	let dir = cwd;
	while (true) {
		const gitPath = join(dir, ".git");
		if (existsSync(gitPath)) {
			try {
				const stat = statSync(gitPath);
				if (stat.isFile()) {
					const content = readFileSync(gitPath, "utf8").trim();
					if (content.startsWith("gitdir: ")) {
						const gitDir = resolve(dir, content.slice(8).trim());
						const headPath = join(gitDir, "HEAD");
						if (!existsSync(headPath)) return null;
						const commonDirPath = join(gitDir, "commondir");
						const commonGitDir = existsSync(commonDirPath)
							? resolve(gitDir, readFileSync(commonDirPath, "utf8").trim())
							: gitDir;
						return { repoDir: dir, commonGitDir };
					}
				} else if (stat.isDirectory()) {
					const headPath = join(gitPath, "HEAD");
					if (!existsSync(headPath)) return null;
					return { repoDir: dir, commonGitDir: gitPath };
				}
			} catch {
				return null;
			}
		}
		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

function loadContextFileFromDir(dir: string): { path: string; content: string } | null {
	const candidates = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];
	for (const filename of candidates) {
		const filePath = join(dir, filename);
		if (existsSync(filePath)) {
			try {
				if (!statSync(filePath).isFile()) {
					continue;
				}
				return {
					path: filePath,
					content: stripBom(readFileSync(filePath, "utf-8")),
				};
			} catch (error) {
				console.error(chalk.yellow(`Warning: Could not read ${filePath}: ${error}`));
			}
		}
	}
	return null;
}

/**
 * 查找嵌套的链接工作树中被本地副本遮蔽的主仓库指令文件。两者属于同一逻辑作用域，不能加载两次。没有遮蔽时返回 undefined，
 * 继续正常继承上级目录的指令。
 *
 * 返回 realpath 规范化后的路径。
 * `git worktree add` 在 `.git` 文件的 `gitdir:` 中写入真实路径，但 cwd 仍可能是符号链接，
 * 例如 macOS 的 `/tmp` 指向 `/private/tmp`。
 */
function findShadowedContextFile(cwd: string): string | undefined {
	const gitPaths = findGitPaths(cwd);
	if (!gitPaths) return undefined;
	const commonGitDir = canonicalizePath(gitPaths.commonGitDir);
	const worktreeRoot = canonicalizePath(gitPaths.repoDir);
	const mainRepoRoot = dirname(commonGitDir);
	// 普通仓库中两个目录相同。同级工作树（`git worktree add ../feat`）的主仓库也不在上级目录中。
	// 这两种情况都返回 false。
	if (!isPathWithin(mainRepoRoot, worktreeRoot) || pathsEqual(worktreeRoot, mainRepoRoot)) return undefined;
	// 只有公共 Git 目录的父目录也检出了同一仓库时，它才是主工作树根目录。
	// 裸仓库布局（`proj/.bare` 和 `proj/main`）中该父目录只存放裸仓库，不跟踪文件。
	// 子模块的 gitdir 没有 `commondir`，会落在 `.git/modules` 下。
	if (!pathsEqual(canonicalizePath(join(mainRepoRoot, ".git")), commonGitDir)) return undefined;
	const worktreeContextFile = loadContextFileFromDir(worktreeRoot);
	return worktreeContextFile ? join(mainRepoRoot, basename(worktreeContextFile.path)) : undefined;
}

/** 先读取智能体目录的全局指令，再从最外层父目录依次加载到工作目录。每个目录只取一个有效文件。 */
export function loadProjectContextFiles(options: {
	cwd: string;
	agentDir: string;
}): Array<{ path: string; content: string }> {
	const resolvedCwd = resolvePath(options.cwd);
	const resolvedAgentDir = resolvePath(options.agentDir);

	const contextFiles: Array<{ path: string; content: string }> = [];
	// 用真实路径和平台的大小写规则去重。智能体目录可能通过符号链接或 Windows 上不同的
	// 路径大小写（`C:\Temp\demo` 和 `C:\Temp\Demo`）指向某个上级文件，同一文件只注入一次。
	const seenPathKeys = new Set<string>();

	const globalContext = loadContextFileFromDir(resolvedAgentDir);
	if (globalContext) {
		contextFiles.push(globalContext);
		seenPathKeys.add(getResourcePathKey(globalContext.path));
	}

	const ancestorContextFiles: Array<{ path: string; content: string }> = [];

	const shadowedContextFile = findShadowedContextFile(resolvedCwd);
	let currentDir = resolvedCwd;

	while (true) {
		const contextFile = loadContextFileFromDir(currentDir);
		// 比较目录的真实路径。如果工作树中的 AGENTS.md 链接到主仓库的同名文件，解析文件本身会得到被遮蔽的路径。
		const isShadowed =
			shadowedContextFile !== undefined &&
			contextFile !== null &&
			pathsEqual(join(canonicalizePath(currentDir), basename(contextFile.path)), shadowedContextFile);
		if (contextFile && !isShadowed) {
			const pathKey = getResourcePathKey(contextFile.path);
			if (!seenPathKeys.has(pathKey)) {
				ancestorContextFiles.unshift(contextFile);
				seenPathKeys.add(pathKey);
			}
		}

		const parentDir = dirname(currentDir);
		if (parentDir === currentDir) break;
		currentDir = parentDir;
	}

	contextFiles.push(...ancestorContextFiles);

	return contextFiles;
}
