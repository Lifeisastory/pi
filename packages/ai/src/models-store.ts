import type { AnyModel } from "./types.ts";

export interface ModelsStoreEntry {
	/** 持久化保存的各类模型。 */
	models: readonly AnyModel[];
	/** 远程目录 Last-Modified 响应头对应的 Unix 时间戳。 */
	lastModified?: number;
	/** 最近一次完成远程检查的 Unix 时间戳。 */
	checkedAt?: number;
	/** 远程目录 ETag 响应头中的不透明校验值，连同引号原样保存，并作为 If-None-Match 发回。 */
	etag?: string;
	/** 提供商获取目录的来源。不同运行间来源可能改变，例如 Radius 网关的源地址。原样保存，提供商会忽略其他来源的目录。 */
	source?: string;
}

export interface ModelsStoreOperationOptions {
	signal?: AbortSignal;
}

/** 按提供商 ID 索引的持久化模型目录。 */
export interface ModelsStore {
	read(providerId: string, options?: ModelsStoreOperationOptions): Promise<ModelsStoreEntry | undefined>;
	write(providerId: string, entry: ModelsStoreEntry, options?: ModelsStoreOperationOptions): Promise<void>;
	delete(providerId: string, options?: ModelsStoreOperationOptions): Promise<void>;
}

export class InMemoryModelsStore implements ModelsStore {
	private readonly entries = new Map<string, ModelsStoreEntry>();

	async read(providerId: string, options?: ModelsStoreOperationOptions): Promise<ModelsStoreEntry | undefined> {
		options?.signal?.throwIfAborted();
		const entry = this.entries.get(providerId);
		return entry ? structuredClone(entry) : undefined;
	}

	async write(providerId: string, entry: ModelsStoreEntry, options?: ModelsStoreOperationOptions): Promise<void> {
		options?.signal?.throwIfAborted();
		this.entries.set(providerId, structuredClone(entry));
	}

	async delete(providerId: string, options?: ModelsStoreOperationOptions): Promise<void> {
		options?.signal?.throwIfAborted();
		this.entries.delete(providerId);
	}
}
