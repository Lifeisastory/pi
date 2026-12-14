/** 精确匹配提供商 ID 和显示名称，忽略大小写和引用文本两端的空白。 */
export function findMatchingProviders<T extends { id: string; name: string }>(
	providers: readonly T[],
	providerRef: string,
): T[] {
	const normalized = providerRef.trim().toLowerCase();
	if (!normalized) return [];
	return providers.filter(
		(provider) => provider.id.toLowerCase() === normalized || provider.name.toLowerCase() === normalized,
	);
}
