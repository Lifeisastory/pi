import type { ProviderEnv } from "./types.ts";
import { getProviderEnvValue } from "./utils/provider-env.ts";

const variables = new Map([
	["openai", "OPENAI_API_KEY"],
	["deepseek", "DEEPSEEK_API_KEY"],
	["anthropic", "ANTHROPIC_API_KEY"],
]);

export function findEnvKeys(provider: string): string[] | undefined {
	const name = variables.get(provider);
	return name ? [name] : undefined;
}

export function getEnvApiKey(provider: string, env?: ProviderEnv): string | undefined {
	const name = variables.get(provider);
	return name ? getProviderEnvValue(name, env) : undefined;
}
