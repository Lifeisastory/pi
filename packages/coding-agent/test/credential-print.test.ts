import { InMemoryModelsStore } from "@earendil-works/pi-ai";
import { describe, expect, test, vi } from "vitest";
import { parseArgs } from "../src/cli/args.ts";
import { runAuthCommand } from "../src/cli/auth.ts";
import { AuthCommandError, isAuthCommandHelp, parseAuthCommand } from "../src/cli/auth-command.ts";
import { resolveCredentialForPrint } from "../src/cli/credential-print.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";

async function createRuntime(credentials: AuthStorage): Promise<ModelRuntime> {
	return ModelRuntime.create({
		credentials,
		modelsPath: null,
		modelsStore: new InMemoryModelsStore(),
		allowModelNetwork: false,
	});
}

describe("credential print commands", () => {
	test("prints a resolved API key", async () => {
		const runtime = await createRuntime(AuthStorage.inMemory({ openai: { type: "api_key", key: "test-api-key" } }));
		const args = parseArgs(["--provider", "openai"]);

		await expect(resolveCredentialForPrint(args, runtime, "api_key")).resolves.toBe("test-api-key");
	});

	test("resolves --model without --provider only among catalog models of configured providers", async () => {
		const runtime = await createRuntime(
			AuthStorage.inMemory({
				openai: { type: "api_key", key: "openai-test-key" },
				anthropic: { type: "api_key", key: "anthropic-test-key" },
			}),
		);

		// anthropic has no gpt-5.5; an uncatalogued id on a configured provider must not count as a match.
		await expect(resolveCredentialForPrint(parseArgs(["--model", "gpt-5.5"]), runtime, "api_key")).resolves.toBe(
			"openai-test-key",
		);
	});

	test("resolves --model without --provider for a key from an environment variable", async () => {
		// #12667: only auth.json credentials were considered, so env and models.json keys gave "Model not found".
		vi.stubEnv("OPENAI_API_KEY", "env-test-key");
		try {
			const runtime = await createRuntime(AuthStorage.inMemory({}));
			await expect(
				resolveCredentialForPrint(parseArgs(["--model", "openai/gpt-5.5"]), runtime, "api_key"),
			).resolves.toBe("env-test-key");
		} finally {
			vi.unstubAllEnvs();
		}
	});

	test("rejects unknown auth options before resolving credentials", async () => {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			expect(
				await runAuthCommand(["auth", "check", "--provider", "openai", "--credentails"], new AbortController()),
			).toBe(2);
			expect(errorSpy.mock.calls.flat().join("\n")).toContain("--credentails");
		} finally {
			errorSpy.mockRestore();
		}
	});

	test("parses credential commands and rejects invalid arguments or credential types", async () => {
		const runtime = await createRuntime(AuthStorage.inMemory());
		expect(() => parseAuthCommand(["auth", "print-bearer-token"])).toThrow(AuthCommandError);
		expect(parseAuthCommand(["auth", "print-api-key", "--provider", "openai"])).toEqual({
			kind: "api_key",
			args: ["--provider", "openai"],
			json: false,
			credentials: false,
			noRefresh: false,
		});
		expect(isAuthCommandHelp(["auth", "--help"])).toBe(true);
		expect(isAuthCommandHelp(["auth", "print-api-key", "--help"])).toBe(true);
		expect(isAuthCommandHelp(["auth", "check", "--help"])).toBe(true);
		expect(() => parseAuthCommand(["auth", "unknown"])).toThrow(AuthCommandError);
		await expect(resolveCredentialForPrint(parseArgs([]), runtime, "api_key")).rejects.toThrow(
			"requires --provider <provider> or --model <model>",
		);
	});
});
