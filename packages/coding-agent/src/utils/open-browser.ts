import { spawn } from "node:child_process";

/**
 * 使用平台浏览器或默认处理程序打开 URL 或文件。
 *
 * 整个过程不经过 Shell。Windows 上禁用 `cmd /c start`，
 * 因为 cmd.exe 会在 `start` 执行前重新解析 &、|、^ 等元字符，可能导致不可信 URL 注入命令。
 */
export function openBrowser(target: string): void {
	const [cmd, args]: [string, string[]] =
		process.platform === "darwin"
			? ["open", [target]]
			: process.platform === "win32"
				? ["rundll32", ["url.dll,FileProtocolHandler", target]]
				: ["xdg-open", [target]];

	// spawn 通过 error 事件报告启动失败（例如缺少 xdg-open）。调用方仍会将目标提供给用户，
	// 不能让启动失败导致进程崩溃。在 WSL 上，xdg-open 会启动 explorer.exe，
	// 若 cwd 的 \\wsl.localhost\... 路径超过 MAX_PATH 则会失败（#11592）。
	// 打开 URL 不需要使用 Pi 的工作目录。
	spawn(cmd, args, { stdio: "ignore", detached: true, cwd: "/" })
		.on("error", () => {})
		.unref();
}
