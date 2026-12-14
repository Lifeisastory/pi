import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelsDevV2Catalog } from "../catalog/sources/models-dev.ts";
import { getSupportedThinkingLevels } from "../src/models.ts";
import type { Api, Model } from "../src/types.ts";
import { writeUpstreamMock } from "./catalog-generation-utils.ts";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const temporaryRoots: string[] = [];

afterEach(() => {
	for (const root of temporaryRoots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function generateCatalog(modelsDev: ModelsDevV2Catalog, provider: string): Record<string, Model<Api>> {
	const root = mkdtempSync(join(tmpdir(), "pi-claude-generation-"));
	temporaryRoots.push(root);
	const preloadPath = join(root, "mock-catalog.mjs");
	const outputPath = join(root, "catalog");
	writeUpstreamMock(preloadPath, {
		openai: {
			models: {
				"gpt-4o": {
					id: "gpt-4o",
					name: "GPT-4o",
					type: "chat",
					modalities: { input: ["text"], output: ["text"] },
					capabilities: { tools: { supported: true }, reasoning: { supported: false } },
					api: { responses: { base_url: "https://example.test/v1" } },
				},
			},
		},
		...modelsDev,
	});
	const result = spawnSync(
		process.execPath,
		["--import", pathToFileURL(preloadPath).href, "catalog/generate.ts", "--json-only", "--json-output", outputPath],
		{ cwd: packageRoot, encoding: "utf8", timeout: 10_000 },
	);
	expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
	return JSON.parse(readFileSync(join(outputPath, `providers/${provider}.json`), "utf8")) as Record<
		string,
		Model<Api>
	>;
}

describe("Claude thinking off", () => {
	it("keeps thinking off unsupported on the authored Fable 5.2 when models.dev does not list it", () => {
		const models = generateCatalog({}, "anthropic");
		expect(getSupportedThinkingLevels(models["claude-fable-5-2"])).not.toContain("off");
	});
});
