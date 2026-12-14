// 工具模式常重复使用少数几种正则表达式，而 RegExp 执行后占用较多内存。只要仍有编译后的模式使用某个表达式，
// 其他模式就可以复用它。缓存以弱引用保存值，RegExp 被回收时会删除对应条目，不延长其生命周期。

/**
 * 按 `pattern` 源文本共享正则表达式。默认使用 ECMAScript 的 `u` 标志。
 * 某些旧模式中的转义在此标志下不合法，编译失败时会去掉该标志重试。
 */
export function sharedRegex(source: string): RegExp {
	const hit = regexes.get(source)?.deref();
	if (hit !== undefined) return hit;
	let re: RegExp;
	try {
		re = new RegExp(source, "u");
	} catch {
		re = new RegExp(source);
	}
	regexes.set(source, new WeakRef(re));
	regexCleanup.register(re, source);
	return re;
}

const regexes = new Map<string, WeakRef<RegExp>>();

const regexCleanup = new FinalizationRegistry<string>((source) => {
	if (regexes.get(source)?.deref() === undefined) regexes.delete(source);
});

/** 缓存中的正则表达式数量，供测试使用。 */
export function sharedRegexCount(): number {
	return regexes.size;
}
