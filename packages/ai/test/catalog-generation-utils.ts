import { writeFileSync } from "node:fs";
import type { ModelsDevV2Catalog } from "../catalog/sources/models-dev.ts";

/** 模拟目录数据源，拒绝非预期网络请求。 */
export function writeUpstreamMock(preloadPath: string, modelsDev: ModelsDevV2Catalog): void {
	const responses = {
		"https://models.dev/experimental/v2.0/api.json": modelsDev,
	};
	writeFileSync(
		preloadPath,
		`const responses = ${JSON.stringify(responses)};\n` +
			`globalThis.fetch = async (input) => {\n` +
			`  const url = String(input);\n` +
			`  if (url in responses) return Response.json(responses[url]);\n` +
			`  throw new Error(\`Unexpected fetch: \${url}\`);\n` +
			`};\n`,
	);
}
