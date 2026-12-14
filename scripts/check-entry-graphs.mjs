#!/usr/bin/env node
/**
 * 对每个公开入口限制运行时依赖规模。
 *
 * 包的 `exports` 映射定义了公开模块。一次意外的 `export *` 就可能让轻量入口引入整个聚合模块。
 * 例如经聚合模块导入单个纯函数，可能需要加载约 37 MB 的模块依赖，通常要测量进程才能察觉。
 * 这里遍历所有公开入口的值导入关系并逐项核对预算，让此类回归在提交阶段暴露。
 *
 * 只统计运行时的值导入。Node 执行前，`import type` 和 `export type` 已被擦除。
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 记录工作区包名到源码根目录的映射，以便跨包跟踪导入。 */
const WORKSPACE = {
	"@earendil-works/pi-ai": "packages/ai/src",
	"@earendil-works/pi-agent-core": "packages/agent/src",
	"@earendil-works/pi-telemetry": "packages/telemetry/src",
	"@earendil-works/pi-schema": "packages/schema/src",
};

/** 仅对列出的入口限制可达的依赖范围，未设预算的入口不受限制。 */
const BUDGETS = {
	"packages/coding-agent": {
		".": { maxFiles: 150, forbid: ["coding-agent/src/cli/", "coding-agent/src/modes/", "extensions/"] },
		"./coding-session": {
			maxFiles: 120,
			forbid: [
				"models.generated.ts",
				"packages/tui/src/",
				"packages/mcp/src/",
				"packages/codemode/src/",
				"coding-agent/src/modes/",
				"extensions/",
				"tools/renderers/",
				"core/agent-session.ts",
				"core/resource-loader.ts",
			],
		},
		"./tools": {
			maxFiles: 32,
			forbid: [
				"packages/tui/src/",
				"packages/ai/src/index.ts",
				"coding-agent/src/modes/",
				"extensions/",
				"tools/renderers/",
				"tool-definition-wrapper.ts",
			],
		},
	},
	"packages/schema": {
		// 从 TypeBox 引入的格式检查代码约 40 KB，只能通过 ./formats 加载。
		".": { maxFiles: 10, forbid: ["schema/src/formats/"] },
	},
	"packages/ai": {
		"./models": {
			// 请求追踪依赖 pi-ai 的 telemetry.ts 和 pi-telemetry 主入口（index、noop、metrics、memory）。
			// 请求身份还需加载 utils/identity.ts 及其版本常量。
			maxFiles: 20,
			forbid: ["providers/", "models.generated.ts", "index.ts", "utils/validation.ts", "utils/string-enum.ts"],
			allow: ["packages/telemetry/src/index.ts"],
		},
		"./utils/*": {
			maxFiles: 3,
			forbid: ["providers/", "api/", "index.ts"],
			overrides: {
				// 工具参数由 pi-schema 校验，涵盖验证器、类型转换以及此前 TypeBox 默认启用的格式检查。
				// 过去 TypeBox 属于外部依赖，不计入工作区预算。
				"./utils/validation": { maxFiles: 42, forbid: ["providers/", "api/", "packages/ai/src/index.ts"] },
			},
		},
	},
};

const SPEC = /(?:^|\n)\s*(?:import|export)\s+(?!type\s)([^;]*?\sfrom\s*)?["']([^"']+)["']/g;

function resolveSpec(spec, fromFile) {
	if (spec.startsWith("node:")) return null;
	if (spec.startsWith(".")) {
		const base = resolve(dirname(fromFile), spec);
		for (const candidate of [base, `${base}.ts`, `${base}/index.ts`]) {
			if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
		}
		return null;
	}
	for (const [name, src] of Object.entries(WORKSPACE)) {
		if (spec === name) return resolve(ROOT, src, "index.ts");
		if (!spec.startsWith(`${name}/`)) continue;
		const tail = spec.slice(name.length + 1);
		for (const candidate of [`${tail}.ts`, `${tail}/index.ts`, tail]) {
			const file = resolve(ROOT, src, candidate);
			if (existsSync(file) && statSync(file).isFile()) return file;
		}
	}
	return null; // 外部依赖不计入工作区依赖图。
}

/** 跟踪入口可达的工作区源码。每个文件只计一次，避免循环导入或多条路径导致重复统计。 */
function walk(entryFile) {
	const seen = new Set();
	const queue = [entryFile];
	while (queue.length > 0) {
		const file = queue.pop();
		if (seen.has(file) || file.endsWith(".json")) continue;
		seen.add(file);
		for (const match of readFileSync(file, "utf8").matchAll(SPEC)) {
			const target = resolveSpec(match[2], file);
			if (target) queue.push(target);
		}
	}
	return seen;
}

/** 导出映射中的 `./dist/coding-session.js` 对应磁盘上的 `src/coding-session.ts`。 */
function sourceFor(pkgDir, distPath) {
	const rel = distPath.replace(/^\.\/dist\//, "").replace(/\.js$/, ".ts");
	const file = resolve(ROOT, pkgDir, "src", rel);
	return existsSync(file) ? file : undefined;
}

function expand(pkgDir, entry, target) {
	if (!entry.includes("*")) return [[entry, target]];
	const dir = resolve(ROOT, pkgDir, "src", dirname(target.replace(/^\.\/dist\//, "")));
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((name) => name.endsWith(".ts"))
		.map((name) => [entry.replace("*", name.replace(/\.ts$/, "")), target.replace("*", name.replace(/\.ts$/, ""))]);
}

let failures = 0;
for (const [pkgDir, budgets] of Object.entries(BUDGETS)) {
	const manifest = JSON.parse(readFileSync(resolve(ROOT, pkgDir, "package.json"), "utf8"));
	for (const [entry, budget] of Object.entries(budgets)) {
		const declared = manifest.exports?.[entry];
		if (!declared) {
			console.error(`${pkgDir} declares no export "${entry}" but a budget exists for it`);
			failures += 1;
			continue;
		}
		const target = typeof declared === "string" ? declared : declared.import;
		for (const [name, distPath] of expand(pkgDir, entry, target)) {
			// 通配符入口的预算适用于它导出的每个文件，除非 `overrides` 为该文件单独指定预算。
			const limits = budget.overrides?.[name] ?? budget;
			const source = sourceFor(pkgDir, distPath);
			if (!source) {
				console.error(`${pkgDir} export "${name}" points at ${distPath}, which has no source file`);
				failures += 1;
				continue;
			}
			const graph = [...walk(source)].map((file) => relative(ROOT, file).split(sep).join("/"));
			if (graph.length > limits.maxFiles) {
				console.error(
					`${pkgDir} export "${name}" reaches ${graph.length} files, budget ${limits.maxFiles}\n` +
						graph.map((file) => `    ${file}`).join("\n"),
				);
				failures += 1;
			}
			for (const pattern of limits.forbid ?? []) {
				const hit = graph.filter((file) => file.includes(pattern) && !(limits.allow ?? []).some((allowed) => file.endsWith(allowed)));
				if (hit.length > 0) {
					console.error(`${pkgDir} export "${name}" must not reach ${pattern}:\n${hit.map((f) => `    ${f}`).join("\n")}`);
					failures += 1;
				}
			}
		}
	}
}

if (failures > 0) {
	console.error(`\n${failures} entry-point budget violation(s).`);
	process.exit(1);
}
console.log("Entry point graphs are within budget.");
