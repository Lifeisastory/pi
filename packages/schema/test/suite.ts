// 加载仓库中收录的 JSON-Schema-Test-Suite 测试文件、远程文档和官方元模式。

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { JsonSchema } from "../src/index.ts";

/** 一个测试文件在 `tests/` 下的相对路径及其测试分组。 */
export interface SuiteFile {
	readonly name: string;
	readonly draft: "2020-12" | "7";
	readonly groups: readonly SuiteGroup[];
}

/** 一个模式、若干输入值以及各值是否应验证通过。 */
export interface SuiteGroup {
	readonly description: string;
	readonly schema: JsonSchema;
	readonly tests: readonly { readonly description: string; readonly data: unknown; readonly valid: boolean }[];
}

const fixtures = join(import.meta.dirname, "fixtures");
const root = join(fixtures, "json-schema-test-suite");

/** 列出草案 2020-12 和 7 的所有测试文件。 */
export function suiteFiles(): SuiteFile[] {
	const files: SuiteFile[] = [];
	for (const [dir, draft] of [
		["draft2020-12", "2020-12"],
		["draft7", "7"],
	] as const) {
		for (const path of jsonFiles(join(root, "tests", dir))) {
			// 格式测试的目录匹配和已知失败清单都使用正斜杠，Windows 也要生成相同的用例名。
			const name = relative(join(root, "tests"), path)
				.replaceAll("\\", "/")
				.replace(/\.json$/, "");
			files.push({ name, draft, groups: JSON.parse(readFileSync(path, "utf8")) });
		}
	}
	return files;
}

/** 按 URI 索引测试引用的远程文档和元模式，每次返回新副本。 */
export function suiteSchemas(): Record<string, JsonSchema> {
	const schemas: Record<string, JsonSchema> = {};
	const remotes = join(root, "remotes");
	for (const path of jsonFiles(remotes)) {
		schemas[`http://localhost:1234/${relative(remotes, path).replaceAll("\\", "/")}`] = readJson(path);
	}
	const meta = join(fixtures, "meta-schemas");
	schemas["http://json-schema.org/draft-07/schema"] = readJson(join(meta, "draft-07-schema.json"));
	schemas["https://json-schema.org/draft/2020-12/schema"] = readJson(join(meta, "draft2020-12-schema.json"));
	for (const vocabulary of [
		"core",
		"applicator",
		"unevaluated",
		"validation",
		"meta-data",
		"format-annotation",
		"content",
	]) {
		schemas[`https://json-schema.org/draft/2020-12/meta/${vocabulary}`] = readJson(
			join(meta, `draft2020-12-meta-${vocabulary}.json`),
		);
	}
	return schemas;
}

function readJson(path: string): JsonSchema {
	return JSON.parse(readFileSync(path, "utf8"));
}

function jsonFiles(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir).sort()) {
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) out.push(...jsonFiles(path));
		else if (entry.endsWith(".json")) out.push(path);
	}
	return out;
}
