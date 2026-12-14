// 内置提供商与 API 密钥环境变量的映射。列举变量名和读取密钥分别处理，查询配置来源时不必接触密钥。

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

/** 只查找当前提供商对应的密钥，优先采用传入的环境配置。 */
export function getEnvApiKey(provider: string, env?: ProviderEnv): string | undefined {
	const name = variables.get(provider);
	return name ? getProviderEnvValue(name, env) : undefined;
}
