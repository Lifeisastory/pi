// 多个已编译模式共享的值不应妨碍垃圾回收。引用正则表达式的模式被回收后，对应缓存也应失效。

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.ts";
import { sharedRegexCount } from "../src/shared.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

async function collectGarbage(): Promise<void> {
	for (let round = 0; round < 6; round++) {
		await new Promise((resolve) => setImmediate(resolve));
		gc();
	}
}

describe("shared checks", () => {
	it("share the module-level check of a bare type", () => {
		const a = compile({ type: "string", description: "a" });
		const b = compile({ type: "string", title: "b" });
		expect(a.check).toBe(b.check);
	});

	it("share a pattern's regular expression and drop it with the last schema that uses it", async () => {
		await collectGarbage();
		const before = sharedRegexCount();
		let validators: { check: object }[] | undefined = Array.from({ length: 50 }, (_, i) =>
			compile({ type: "string", pattern: `^unique-${i}$` }),
		);
		const again = compile({ type: "string", pattern: "^unique-0$" });
		expect(sharedRegexCount()).toBe(before + 50);
		expect(again.check("unique-0")).toBe(true);
		const check = new WeakRef(validators[0].check);
		validators = undefined;
		await collectGarbage();
		// `again` 仍在使用 ^unique-0$，其余 49 个正则表达式均已回收。
		expect(check.deref()).toBeUndefined();
		expect(sharedRegexCount()).toBe(before + 1);
	});
});
