import { afterEach, describe, expect, it, vi } from "vitest";
import { findEnvKeys, getEnvApiKey } from "../src/env-api-keys.ts";

describe("environment API keys", () => {
	afterEach(() => vi.unstubAllEnvs());
	it.each(["openai", "deepseek", "anthropic"])("uses only the designated API key for %s", (provider) => {
		const variable = `${provider.toUpperCase()}_API_KEY`;
		vi.stubEnv(variable, "ambient");
		vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "unrelated");
		vi.stubEnv("ANTHROPIC_OAUTH_TOKEN", "unrelated");
		expect(findEnvKeys(provider)).toEqual([variable]);
		expect(getEnvApiKey(provider)).toBe("ambient");
		expect(getEnvApiKey(provider, { [variable]: "scoped" })).toBe("scoped");
		vi.stubEnv(variable, undefined);
		expect(getEnvApiKey(provider)).toBeUndefined();
	});
	it("does not infer secrets for custom endpoints", () => {
		expect(findEnvKeys("custom")).toBeUndefined();
		expect(getEnvApiKey("custom")).toBeUndefined();
	});
});
