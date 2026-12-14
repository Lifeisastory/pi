// 按浏览器应用的发布方式测量各库验证功能的打包体积。用 esbuild 面向浏览器打包并压缩为单文件，禁用代码拆分，
// 再执行 gzip -9。
// 运行 node test/bench/size.ts [--json <file>]。

import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const src = new URL("../../src/", import.meta.url).pathname;

const entries: Record<string, string> = {
	"pi-schema": `export { compile } from ${JSON.stringify(`${src}index.ts`)};`,
	"pi-schema + formats": `export { compile } from ${JSON.stringify(`${src}index.ts`)}; export { formats } from ${JSON.stringify(`${src}formats/index.ts`)};`,
	typebox: `export { Compile } from "typebox/compile";`,
	cfworker: `export { Validator } from "@cfworker/json-schema";`,
	ajv: `export { default } from "ajv/dist/2020.js";`,
	"ajv + ajv-formats": `export { default } from "ajv/dist/2020.js"; export { default as addFormats } from "ajv-formats";`,
	"ata-validator": `export { Validator } from "ata-validator";`,
	// 采用 Zod 文档建议的 `import * as z`。具名导入 `{ z }` 会保留全部语言包，gzip 后约 90
	// KB。分别测量使用原生模式的核心包和增加 z.fromJSONSchema 后的体积。
	zod: `import * as z from "zod"; export const check = (v: unknown) => z.object({ a: z.string() }).safeParse(v).success;`,
	"zod + fromJSONSchema": `import * as z from "zod"; export const fromJSONSchema = z.fromJSONSchema;`,
	omptype: `export { fromJsonSchema } from "@oh-my-pi/omptype";`,
};

/** 按入口记录最小化及 gzip 压缩后的字节数。 */
export type SizeResults = Record<string, { minified: number; gzip: number }>;

const results: SizeResults = {};
for (const [name, contents] of Object.entries(entries)) {
	const output = await build({
		stdin: { contents, resolveDir: src, loader: "ts" },
		bundle: true,
		minify: true,
		format: "esm",
		platform: "browser",
		write: false,
		logLevel: "silent",
	});
	const code = output.outputFiles[0].contents;
	results[name] = { minified: code.length, gzip: gzipSync(code, { level: 9 }).length };
}

console.log("| library | minified | gzip |");
console.log("|---|---:|---:|");
for (const [name, r] of Object.entries(results)) {
	console.log(`| ${name} | ${(r.minified / 1024).toFixed(1)} KB | ${(r.gzip / 1024).toFixed(1)} KB |`);
}
const out = process.argv.indexOf("--json");
if (out >= 0) writeFileSync(process.argv[out + 1], JSON.stringify(results, null, "\t"));
