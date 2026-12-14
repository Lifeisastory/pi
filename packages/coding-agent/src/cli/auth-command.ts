/** 解析认证检查和密钥输出命令。先剥离检查专用选项，再由通用解析器处理提供商与模型参数。 */

import type { AuthResult } from "@earendil-works/pi-ai";
import type { Args } from "./args.ts";
export type AuthCommandKind = "check" | "api_key";
export class AuthCommandError extends Error {}
export function isAuthCommandHelp(args: string[]): boolean {
	return args[0] === "auth" && (!args[1] || args[1] === "help" || args.includes("--help") || args.includes("-h"));
}
export function printAuthCommandHelp(): void {
	console.log(`Usage:
  pi auth login <provider> [--api-key]
  pi auth logout <provider>
  pi auth check [--provider <provider>] [--model <model>] [--json] [--credentials] [--no-refresh]
  pi auth print-api-key [--provider <provider>] [--model <model>]

Login stores an API key in auth.json. Use --credentials or print-api-key only when stdout is private.`);
}
export function parseAuthCommand(args: string[]) {
	if (args[0] !== "auth") return undefined;
	const kind: AuthCommandKind = args[1] === "check" ? "check" : "api_key";
	if (kind === "api_key" && args[1] !== "print-api-key")
		throw new AuthCommandError("Unknown auth command. See pi auth --help.");
	const flags = new Set(["--json", "--credentials", "--no-refresh"]);
	return {
		kind,
		args: args.slice(2).filter((arg) => kind !== "check" || !flags.has(arg)),
		json: args.includes("--json"),
		credentials: args.includes("--credentials"),
		noRefresh: args.includes("--no-refresh"),
	};
}
export function validateAuthCommandArgs(args: Args, kind: AuthCommandKind) {
	const provider = args.provider?.trim() || undefined;
	const model = args.model?.trim() || undefined;
	if (!provider && !model)
		throw new AuthCommandError(
			`${kind === "check" ? "Auth check" : "Credential printing"} requires --provider <provider> or --model <model>`,
		);
	return { provider, model };
}
export function getAuthCredential(auth: AuthResult | undefined): string | undefined {
	return auth?.auth.apiKey;
}
