/** 在交互终端中以不回显的方式读取 API 密钥，交由模型运行时保存。中止输入时不提交凭据。 */

import type { ModelRuntime } from "../core/model-runtime.ts";
import { findMatchingProviders } from "../core/provider-matching.ts";
import { replaceControlCharacters } from "../utils/text.ts";
import type { LoginTerminal } from "./auth-terminal.ts";

export async function runAuthLogin(
	args: string[],
	options: { modelRuntime: ModelRuntime; terminal: LoginTerminal; signal: AbortSignal },
): Promise<number> {
	const { modelRuntime, terminal, signal } = options;
	const names = args.filter((arg) => arg !== "--api-key");
	if (names.length !== 1 || names[0].startsWith("-")) throw new Error("Usage: pi auth login <provider> [--api-key]");
	const provider = findMatchingProviders(modelRuntime.getProviders(), names[0])[0];
	if (!provider) throw new Error(`Unknown provider "${replaceControlCharacters(names[0])}".`);
	if (!terminal.interactive) throw new Error("API key login requires an interactive terminal.");
	await modelRuntime.login(provider.id, "api_key", {
		signal,
		prompt: async (prompt) => {
			const key = (await terminal.secret(`${replaceControlCharacters(prompt.message)}: `, signal)).trim();
			if (!key) throw new Error("An API key is required");
			return key;
		},
	});
	terminal.write(`Saved API key for ${replaceControlCharacters(provider.name)}.`);
	return 0;
}
