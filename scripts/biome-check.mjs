// 使用当前目录中的 biome.json 运行 `biome check --error-on-warnings`。
// Android（Termux）没有原生 Biome 可执行文件，改用 Node 的 WASM 绑定逐个检查文件。
// 用法为 node scripts/biome-check.mjs [--write]。
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { matchesGlob, posix } from "node:path";
import { MemoryFileSystem, main, Workspace } from "@biomejs/wasm-nodejs";

const write = process.argv.includes("--write");

// 平台映射与 @biomejs/biome/bin/biome 一致。
const hasNativeBinary = ["win32", "darwin", "linux"].includes(process.platform) && ["x64", "arm64"].includes(process.arch);

if (hasNativeBinary) {
	const biomeBin = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");
	const args = ["check", "--error-on-warnings", ...(write ? ["--write"] : []), "."];
	const result = spawnSync(process.execPath, [biomeBin, ...args], { stdio: "inherit" });
	if (result.error) throw result.error;
	process.exit(result.status ?? 1);
}

// WASM API 没有 CLI 的文件扫描器。用 Git 枚举跟踪和未跟踪文件并遵循 .gitignore，
// 再按 biome.json 的匹配规则筛选。排除目录时也排除其全部子项。
const configuration = JSON.parse(readFileSync("biome.json", "utf8"));
const patterns = configuration.files?.includes ?? ["**"];
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
	encoding: "utf8",
})
	.split("\0")
	.filter(Boolean)
	.filter((path) => {
		let included = false;
		for (const pattern of patterns) {
			if (pattern.startsWith("!")) {
				const glob = pattern.replace(/^!+/, "");
				if (matchesGlob(path, glob) || matchesGlob(path, `${glob}/**`)) included = false;
			} else if (matchesGlob(path, pattern)) {
				included = true;
			}
		}
		return included;
	});

// WASM 工作区不能读取磁盘。须按项目相对路径预加载 biome.json 引用的 GritQL 插件到内存文件系统，
// 例如将 "./a.grit" 作为 "a.grit" 存储。
main();
const fileSystem = new MemoryFileSystem();
for (const plugin of configuration.plugins ?? []) {
	fileSystem.insert(posix.normalize(plugin), readFileSync(plugin));
}
const workspace = Workspace.withFileSystem(fileSystem);
const { projectKey } = workspace.openProject({ path: process.cwd(), openUninitialized: true });
workspace.updateSettings({ projectKey, configuration, workspaceDirectory: "./" });

function withFile(path, content, run) {
	workspace.openFile({ projectKey, path, content: { type: "fromClient", content, version: 0 } });
	try {
		return run();
	} finally {
		workspace.closeFile({ projectKey, path });
	}
}

/**
 * 判断 Biome 是否支持 `path`。CLI 会跳过 Dockerfile、Shell 脚本等不支持的文件，
 * 但向 WASM 工作区请求这些文件的诊断时，会抛出 "The file does not exist in the workspace"。
 */
function supported(path) {
	const { featuresSupported } = workspace.fileFeatures({ projectKey, path, features: ["lint", "format"] });
	return featuresSupported.lint === "supported" || featuresSupported.format === "supported";
}

let failures = 0;
let checked = 0;
try {
	for (const path of files) {
		if (!supported(path)) continue;
		const original = readFileSync(path, "utf8");
		const fixed = write
			? withFile(
					path,
					original,
					() =>
						workspace.fixFile({
							projectKey,
							path,
							fixFileMode: "safeFixes",
							shouldFormat: false,
							ruleCategories: ["syntax", "lint", "action"],
						}).code,
				)
			: original;
		const { diagnostics, formatted } = withFile(path, fixed, () => {
			const { diagnostics } = workspace.pullDiagnostics({
				projectKey,
				path,
				categories: ["syntax", "lint", "action"],
				pullCodeActions: false,
			});
			// 与 CLI 的 formatWithErrors: false 保持一致，跳过含语法错误的文件。
			const syntax = workspace.pullDiagnostics({ projectKey, path, categories: ["syntax"], pullCodeActions: false });
			const formatted = syntax.errors === 0 ? workspace.formatFile({ projectKey, path }).code : fixed;
			return { diagnostics, formatted };
		});
		if (write && formatted !== original) writeFileSync(path, formatted);
		for (const diagnostic of diagnostics) {
			if (diagnostic.severity === "hint") continue;
			// Biome 的 WASM 构建将版本报告为 0.0.0。为编辑器保留真实的模式地址，仅忽略这一项误报。
			if (
				path === "biome.json" &&
				diagnostic.category === "deserialize" &&
				diagnostic.description === "The configuration schema version does not match the CLI version 0.0.0"
			)
				continue;
			console.error(`${path}: ${diagnostic.severity} ${diagnostic.category ?? ""}: ${diagnostic.description}`);
			failures++;
		}
		if (!write && formatted !== original) {
			console.error(`${path}: formatting differs (run with --write)`);
			failures++;
		}
		checked++;
	}
} finally {
	workspace.free();
}
console.log(`Biome WASM: checked ${checked} files; ${failures} diagnostics.`);
if (failures > 0) process.exitCode = 1;
