import { accessSync, constants } from "node:fs";
import { delimiter, join, win32 } from "node:path";
import { spawn, spawnSync } from "child_process";
import { getBinDir } from "../config.ts";

export interface ShellConfig {
	shell: string;
	args: string[];
	/** 向 Shell 传递命令的方式，可追加到 `args`（默认）、写入标准输入，或设置 `SHELL_COMMAND_ENV_VAR`。 */
	commandTransport?: "argv" | "stdin" | "env";
}

/** 当 `commandTransport` 为 `"env"` 时，用于传递命令的环境变量。 */
export const SHELL_COMMAND_ENV_VAR = "PI_BASH_COMMAND";

function isLegacyWslBashPath(path: string): boolean {
	const normalized = win32.normalize(path).toLowerCase();
	const systemRoot = process.env.SystemRoot;
	if (systemRoot) {
		if (!/^[a-z]:[\\/]/i.test(systemRoot)) return false;
		return ["System32", "Sysnative"].some(
			(directory) => normalized === win32.join(systemRoot, directory, "bash.exe").toLowerCase(),
		);
	}
	// 仅在 Windows 目录未知时才回退到常用的启动器路径。
	return /^[a-z]:\\windows\\(?:system32|sysnative)\\bash\.exe$/.test(normalized);
}

// Windows 版 Bash（Git Bash、MSYS2、Cygwin）使用 Cygwin 运行时解析命令行，
// 带引号的参数超过约 8 KB 会被静默截断，不带引号的参数还会在换行处拆分（#12340）。
// 直接用 `bash -c <command>` 可能只执行部分命令。改用环境变量，确保命令完整传入或整体失败。执行前先清除变量，
// 避免子进程继承。若调用方仍把命令追加到 `args`，变量缺失时立即失败。`unset` 与命令首行共用一行，
// 使 `$LINENO` 和报错行号与 `bash -c` 一致。`--` 防止以 `-` 开头的命令被当作 `eval` 的选项。
const WINDOWS_ENV_COMMAND_RUNNER = `: "\${${SHELL_COMMAND_ENV_VAR}?pi: the command was not passed in ${SHELL_COMMAND_ENV_VAR}}"; eval -- "unset ${SHELL_COMMAND_ENV_VAR}; $${SHELL_COMMAND_ENV_VAR}"`;

function getBashShellConfig(shell: string): ShellConfig {
	if (isLegacyWslBashPath(shell)) return { shell, args: ["-s"], commandTransport: "stdin" };
	if (process.platform === "win32" && isWindowsBashPath(shell)) {
		return { shell, args: ["-c", WINDOWS_ENV_COMMAND_RUNNER], commandTransport: "env" };
	}
	return { shell, args: ["-c"] };
}

// 其他自定义 Shell 仍使用 argv。WindowsApps 下的 `bash.exe` 别名及其包目录启动的是 WSL，
// 无法按此方式接收 Windows 环境变量。
function isWindowsBashPath(path: string): boolean {
	const segments = win32.normalize(path).toLowerCase().split("\\");
	const name = segments.pop();
	return (name === "bash.exe" || name === "bash") && !segments.includes("windowsapps");
}

// Unix 上此写法与 existsSync() 一样调用 access(F_OK)，只是用 try/catch 处理错误。
// Windows 刻意避开 existsSync()，
// 其额外的 stat 检查会拒绝本可运行的商店应用别名（nodejs/node#36790）。
function shellPathExists(path: string): boolean {
	try {
		accessSync(path, constants.F_OK);
		return true;
	} catch {
		return false;
	}
}

function findExecutableOnPath(executable: string): string | null {
	if (process.platform === "win32") {
		// Windows 上使用 'where' 查找并检查返回路径。
		try {
			const result = spawnSync("where", [executable], {
				encoding: "utf-8",
				timeout: 5000,
				windowsHide: true,
			});
			if (result.status === 0 && result.stdout) {
				const firstMatch = result.stdout.trim().split(/\r?\n/)[0];
				if (firstMatch && shellPathExists(firstMatch)) {
					return firstMatch;
				}
			}
		} catch {
			// 忽略查找错误。
		}
		return null;
	}

	// Unix 上使用 'which' 并信任其输出，以兼容 Termux 和特殊文件系统。
	try {
		const result = spawnSync("which", [executable], { encoding: "utf-8", timeout: 5000 });
		if (result.status === 0 && result.stdout) {
			const firstMatch = result.stdout.trim().split(/\r?\n/)[0];
			if (firstMatch) {
				return firstMatch;
			}
		}
	} catch {
		// 忽略查找错误。
	}
	return null;
}

// Git for Windows 将其 POSIX Shell 路径报告为 `<root>/usr/bin/sh.exe`。
const GIT_FOR_WINDOWS_SHELL_SUFFIX = win32.join("usr", "bin", "sh.exe");

/**
 * 查找 PATH 中 git.exe 所属安装目录的 Git Bash。
 * Git 2.47 及以上可用 `git var GIT_SHELL_PATH` 查询实际安装位置，
 * 因此安装目录和 PATH 布局（`cmd`、`bin`、`mingw64\bin`、
 * `ucrt64\bin` 或包管理器生成的转发程序）均不影响查找。返回 `<root>\bin\bash.exe`，
 * 因为这个启动器会配置 MSYSTEM 和 PATH，直接调用 `usr\bin\bash.exe` 可能找不到 `ls` 等工具。
 */
function findGitBashOfGitOnPath(): string | null {
	const git = findExecutableOnPath("git.exe");
	if (!git) return null;
	const result = spawnSync(git, ["var", "GIT_SHELL_PATH"], { encoding: "utf-8", timeout: 5000, windowsHide: true });
	if (result.status !== 0) return null;
	const gitShell = win32.normalize(result.stdout.trim());
	if (!gitShell.toLowerCase().endsWith(`\\${GIT_FOR_WINDOWS_SHELL_SUFFIX}`)) return null;
	const bash = win32.join(gitShell.slice(0, -GIT_FOR_WINDOWS_SHELL_SUFFIX.length), "bin", "bash.exe");
	return shellPathExists(bash) ? bash : null;
}

/**
 * 按平台和可选的显式路径解析 Shell 配置。
 * 1. 优先使用用户指定的 shellPath。
 * 2. Windows 依次查找常见位置的 Git Bash、PATH 中 Git 对应的 Git Bash、PATH 中的 bash。
 * 3. Unix 依次尝试 /bin/bash、PATH 中的 bash，最后回退到 sh。
 */
export function getShellConfig(customShellPath?: string): ShellConfig {
	// 1. 检查用户指定的 Shell 路径。
	if (customShellPath) {
		if (shellPathExists(customShellPath)) {
			return getBashShellConfig(customShellPath);
		}
		throw new Error(`Custom shell path not found: ${customShellPath}`);
	}

	if (process.platform === "win32") {
		// 2. 尝试常见位置的 Git Bash。
		const paths: string[] = [];
		const programFiles = process.env.ProgramFiles;
		if (programFiles) {
			paths.push(`${programFiles}\\Git\\bin\\bash.exe`);
		}
		const programFilesX86 = process.env["ProgramFiles(x86)"];
		if (programFilesX86) {
			paths.push(`${programFilesX86}\\Git\\bin\\bash.exe`);
		}

		for (const path of paths) {
			if (shellPathExists(path)) {
				return getBashShellConfig(path);
			}
		}

		// 3. 通过 PATH 中的 git 查找安装在其他位置的 Git Bash。必须先于通用的 bash.exe 查找，
		// 否则往往会先找到 System32 下的 WSL 启动器。
		const gitBash = findGitBashOfGitOnPath();
		if (gitBash) {
			return getBashShellConfig(gitBash);
		}

		// 4. 最后在 PATH 中查找 bash.exe（Cygwin、MSYS2、WSL 等）。
		const bashOnPath = findExecutableOnPath("bash.exe");
		if (bashOnPath) {
			return getBashShellConfig(bashOnPath);
		}

		throw new Error(
			`No bash shell found. Options:\n` +
				`  1. Install Git for Windows: https://git-scm.com/download/win\n` +
				`  2. Add your bash to PATH (Cygwin, MSYS2, etc.)\n` +
				"  3. Set shellPath in settings.json\n\n" +
				`Searched Git Bash in:\n${paths.map((p) => `  ${p}`).join("\n")}\n` +
				"  the Git for Windows installation of git.exe on PATH",
		);
	}

	// Unix 先尝试 /bin/bash，再查找 PATH 中的 bash，最后回退到 sh。
	if (shellPathExists("/bin/bash")) {
		return getBashShellConfig("/bin/bash");
	}

	const bashOnPath = findExecutableOnPath("bash");
	if (bashOnPath) {
		return getBashShellConfig(bashOnPath);
	}

	return { shell: "sh", args: ["-c"] };
}

/**
 * 仅在 Windows 上缓存成功的 Shell 查找结果，已找到的程序消失后再查。
 * 一次完整查找可能同步启动 `where.exe` 和 `git`，耗时约 100 至 250 毫秒。
 * 用 access() 验证缓存路径只需约 50 微秒，
 * 还能识别 `WindowsApps\Microsoft.PowerShell_8wekyb3d8bbwe\pwsh.exe` 等商店应用的执行别名（MSIX）。查找失败时抛错，不缓存。
 */
export function cacheShellConfig(resolve: () => ShellConfig): () => ShellConfig {
	// Unix 查找 /bin/bash 只需一次 access()，保留原有行为。
	if (process.platform !== "win32") return resolve;
	let cached: ShellConfig | undefined;
	return () => {
		if (!cached || !shellPathExists(cached.shell)) cached = resolve();
		return cached;
	};
}

export const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"] as const;

/** 在 Windows 上查找 PowerShell，优先使用 PowerShell 7。 */
export function getPowerShellConfig(): ShellConfig {
	if (process.platform !== "win32") {
		throw new Error("The powershell tool is only available on Windows.");
	}

	let shell = findExecutableOnPath("pwsh.exe");
	// 安装目录可能位于任意盘符下，也未必加入 PATH。
	const programFiles = process.env.ProgramFiles;
	if (!shell && programFiles) {
		const pwsh7 = win32.join(programFiles, "PowerShell", "7", "pwsh.exe");
		if (shellPathExists(pwsh7)) shell = pwsh7;
	}

	shell ??= findExecutableOnPath("powershell.exe");
	const systemRoot = process.env.SystemRoot;
	if (!shell && systemRoot) {
		const windowsPowerShell = win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
		if (shellPathExists(windowsPowerShell)) shell = windowsPowerShell;
	}

	if (!shell) {
		throw new Error("No PowerShell executable found. Install PowerShell or add powershell.exe/pwsh.exe to PATH.");
	}

	return { shell, args: [...POWERSHELL_ARGS] };
}

export function getShellEnv(): NodeJS.ProcessEnv {
	const binDir = getBinDir();
	const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
	const currentPath = process.env[pathKey] ?? "";
	const pathEntries = currentPath.split(delimiter).filter(Boolean);
	const hasBinDir = pathEntries.includes(binDir);
	const updatedPath = hasBinDir ? currentPath : [binDir, currentPath].filter(Boolean).join(delimiter);

	return {
		...process.env,
		[pathKey]: updatedPath,
	};
}

/**
 * 清理供显示或存储的二进制输出。移除会导致 string-width 崩溃或显示异常的控制字符（保留制表、换行和回车），
 * 以及因 string-width 缺陷可能导致崩溃的 Unicode 行间注释字符 U+FFF9 至 U+FFFB。
 */
export function sanitizeBinaryOutput(str: string): string {
	// 所有移除的字符都只占一个 UTF-16 码元，不会拆分代理对。
	return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFF9-\uFFFB]/g, "");
}

/**
 * 追踪已脱离的子进程，以便父进程收到关闭信号（SIGHUP/SIGTERM）时终止它们。
 */
const trackedDetachedChildPids = new Set<number>();

export function trackDetachedChildPid(pid: number): void {
	trackedDetachedChildPids.add(pid);
}

export function untrackDetachedChildPid(pid: number): void {
	trackedDetachedChildPids.delete(pid);
}

/** 终止所有已追踪的 Shell 进程树。Windows 上会一直等待 taskkill 执行完毕。 */
export function killTrackedDetachedChildren(): void {
	if (trackedDetachedChildPids.size === 0) return;
	if (process.platform === "win32") {
		// 调用方紧接着就会退出，libuv 的作业对象会随之终止 Shell，导致 taskkill /T 再也找不到它的后代，
		// 因此必须等待 taskkill 完成。windowsHide 使其使用独立控制台，避免关闭原控制台时被 SIGHUP 一同终止。
		const pidArgs = [...trackedDetachedChildPids].flatMap((pid) => ["/PID", String(pid)]);
		spawnSync(getTaskkillPath(), ["/F", "/T", ...pidArgs], {
			stdio: "ignore",
			timeout: 2000,
			windowsHide: true,
		});
	} else {
		for (const pid of trackedDetachedChildPids) {
			killProcessTree(pid);
		}
	}
	trackedDetachedChildPids.clear();
}

// 使用可信的 System32 可执行文件，使清理操作不依赖 PATH。
function getTaskkillPath(): string {
	return join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
}

/**
 * 跨平台终止指定进程及所有子进程。
 */
export function killProcessTree(pid: number): void {
	if (process.platform === "win32") {
		try {
			const child = spawn(getTaskkillPath(), ["/F", "/T", "/PID", String(pid)], {
				stdio: "ignore",
				detached: true,
				windowsHide: true,
			});
			// 启动失败会异步触发 "error" 事件，必须处理以防 Node 崩溃。
			child.once("error", () => {});
		} catch {
			// 忽略 taskkill 失败。
		}
	} else {
		if (process.platform === "darwin") {
			// macOS 释放进程组锁后才逐个发送信号。子进程被杀死可能先唤醒等待它的 Shell，
			// 导致取消 `a; b` 时仍启动 b（#11252）。先暂停整个组可减少这一竞态，但不能保证原子性。
			// SIGKILL 仍能终止已暂停的进程。Linux 在向组发送信号时一直持有 tasklist_lock，
			// 而子进程退出通知需要它的写锁，因此 Shell 会先收到信号，再得知子进程已退出。
			try {
				process.kill(-pid, "SIGSTOP");
			} catch {
				// 即使暂停失败，也要继续尝试终止进程组，并在必要时回退到终止单个进程。
			}
		}
		// Unix、Linux 和 macOS 使用 SIGKILL。
		try {
			process.kill(-pid, "SIGKILL");
		} catch {
			// 若无法终止进程组，则仅终止目标子进程。
			try {
				process.kill(pid, "SIGKILL");
			} catch {
				// 进程已退出。
			}
		}
	}
}
