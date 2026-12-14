import { InMemoryModelsStore } from "@earendil-works/pi-ai";
import { describe, expect, test, vi } from "vitest";
import { runAuthLogin } from "../src/cli/auth-login.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";

async function setup() {
	const credentials = AuthStorage.inMemory();
	const modelRuntime = await ModelRuntime.create({
		credentials,
		modelsPath: null,
		modelsStore: new InMemoryModelsStore(),
		allowModelNetwork: false,
	});
	const terminal = {
		interactive: true,
		secret: vi.fn(async () => " secret-key "),
		question: vi.fn(async () => ""),
		write: vi.fn(),
		error: vi.fn(),
	};
	const run = (args: string[]) => runAuthLogin(args, { modelRuntime, terminal, signal: new AbortController().signal });
	return { credentials, run, terminal };
}

describe("pi auth login", () => {
	test.each(["anthropic", "openai", "deepseek"])("saves only a privately prompted key for %s", async (provider) => {
		const { credentials, run, terminal } = await setup();
		expect(await run([provider])).toBe(0);
		expect(terminal.secret).toHaveBeenCalledOnce();
		expect(terminal.question).not.toHaveBeenCalled();
		expect(JSON.stringify(terminal.write.mock.calls)).not.toContain("secret-key");
		expect(await credentials.read(provider)).toEqual({ type: "api_key", key: "secret-key" });
	});
	test("rejects unknown providers and extra arguments before prompting", async () => {
		const { run, terminal } = await setup();
		await expect(run(["unknown"])).rejects.toThrow("Unknown provider");
		await expect(run(["openai", "extra"])).rejects.toThrow("Usage");
		expect(terminal.secret).not.toHaveBeenCalled();
	});
	test("requires a terminal and a nonempty key", async () => {
		const { run, terminal, credentials } = await setup();
		terminal.interactive = false;
		await expect(run(["openai"])).rejects.toThrow("interactive terminal");
		terminal.interactive = true;
		terminal.secret.mockResolvedValueOnce(" ");
		await expect(run(["openai", "--api-key"])).rejects.toThrow();
		expect(await credentials.read("openai")).toBeUndefined();
	});
});
