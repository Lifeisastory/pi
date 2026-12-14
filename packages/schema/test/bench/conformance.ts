// 对仓库内的 JSON-Schema-Test-Suite（草案 2020-12 和 7）按 core、optional、
// optional/format 分组比较各库的一致性。为各库提供远程文档和元模式。pi-schema 启用自己的格式检查，
// 其他库使用内置检查或不检查格式。Zod 通过 z.fromJSONSchema 导入模式，部分关键字和所有远程 $ref
// 都会被拒绝，对应模式下的测试全部计为失败。
// 运行 node test/bench/conformance.ts [--json <file>]。

import { writeFileSync } from "node:fs";
import { formats } from "../../src/formats/index.ts";
import { suiteFiles, suiteSchemas } from "../suite.ts";
import { candidates } from "./candidates.ts";

/** 按分组（如 "draft2020-12 core"）和参测库名称记录通过数与总数。 */
export type ConformanceResults = Record<string, { total: number; passed: Record<string, number> }>;

const results: ConformanceResults = {};
for (const file of suiteFiles()) {
	const kind = file.name.includes("/optional/format/")
		? "format"
		: file.name.includes("/optional/")
			? "optional"
			: "core";
	const section = `${file.name.split("/")[0]} ${kind}`;
	results[section] ??= { total: 0, passed: Object.fromEntries(candidates.map((c) => [c.name, 0])) };
	for (const group of file.groups) {
		results[section].total += group.tests.length;
		for (const candidate of candidates) {
			let check: ((v: unknown) => boolean) | undefined;
			try {
				check = candidate.prepare(structuredClone(group.schema), {
					draft: file.draft,
					schemas: suiteSchemas(),
					formats: kind === "format" ? formats : undefined,
					suite: true,
				}).check;
			} catch {
				continue; // 库无法编译某个模式时，该模式下的所有测试都计为失败。
			}
			for (const test of group.tests) {
				try {
					if (check(test.data) === test.valid) results[section].passed[candidate.name]++;
				} catch {
					// 检查时抛出异常即算该测试失败。
				}
			}
		}
	}
}

const names = candidates.map((c) => c.name);
console.log(`| section | tests | ${names.join(" | ")} |`);
console.log(`|---|---:|${names.map(() => "---:").join("|")}|`);
for (const [section, r] of Object.entries(results)) {
	console.log(`| ${section} | ${r.total} | ${names.map((n) => r.passed[n]).join(" | ")} |`);
}
const out = process.argv.indexOf("--json");
if (out >= 0) writeFileSync(process.argv[out + 1], JSON.stringify(results, null, "\t"));
