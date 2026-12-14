import type { Models, MutableModels } from "../models.ts";
import { PI_AI_VERSION } from "./version.ts";

/**
 * 向提供商发送的 `User-Agent`。
 * - detailed：`pi`/<版本> (<平台>; <运行时>/<运行时版本>; <架构>)，Node.js 和 Bun 之外使用 `pi`/<版本> (browser)。
 * - short：`pi`。
 * - `{ custom }`：指定的值。
 */
export type UserAgentMode = "short" | "detailed" | { custom: string };

/** 请求归属信息。`getAttributionHeaders()` 将字段映射到各提供商的请求头。 */
export interface ClientAttribution {
	/** 应用名称，对应 OpenRouter 标题、NVIDIA 调用来源（首字母大写）和 OpenCode 客户端。 */
	name: string;
	/** 应用 URL，对应 OpenRouter 的 `HTTP-Referer`，也是其排行榜中按源地址分组的应用标识。 */
	url: string;
	/**
	 * 应用类别，如 `["cli-agent"]`，以逗号分隔写入 OpenRouter 的 `X-OpenRouter-Categories`。
	 */
	categories?: string[];
}

/** pi-agent-core 和代码智能体共用的 Pi 请求归属信息。 */
export const PI_ATTRIBUTION: ClientAttribution = { name: "pi", url: "https://pi.dev", categories: ["cli-agent"] };

/**
 * pi-ai 向提供商标识调用应用的方式。所有字段都可省略。默认发送含 pi-ai 版本的详细 `User-Agent`，
 * 不附加归属请求头。使用纯 JSON，支持持久化。
 */
export interface ClientIdentity {
	/** 默认为 detailed。 */
	userAgent?: UserAgentMode;
	/** 提供商归属请求头。省略或设为 `null` 时不发送；`null` 还会关闭合并其他身份时继承的归属信息。 */
	attribution?: ClientAttribution | null;
	/** 详细 `User-Agent` 中的版本号，默认为 pi-ai 的版本。 */
	version?: string;
}

/** 请求的目标提供商和端点。 */
export interface ClientIdentityTarget {
	readonly provider: string;
	readonly baseUrl: string;
}

const NVIDIA_NIM_HOST = "integrate.api.nvidia.com";
const OPENCODE_HOST = "opencode.ai";

/** 逐字段合并身份信息，后者优先，忽略 undefined。 */
export function mergeClientIdentity(...sources: (ClientIdentity | undefined)[]): ClientIdentity | undefined {
	let merged: ClientIdentity | undefined;
	for (const source of sources) {
		if (!source) continue;
		merged = { ...merged };
		if (source.userAgent !== undefined) merged.userAgent = source.userAgent;
		if (source.attribution !== undefined) merged.attribution = source.attribution;
		if (source.version !== undefined) merged.version = source.version;
	}
	return merged;
}

/** 详细 `User-Agent` 中的版本号。 */
export function getClientVersion(identity?: ClientIdentity): string {
	return identity?.version ?? PI_AI_VERSION;
}

function runtimeDescription(): string | undefined {
	if (typeof process === "undefined") return undefined;
	const versions = process.versions;
	if (versions?.bun) return `bun/${versions.bun}`;
	if (versions?.node) return `node/${process.version}`;
	return undefined;
}

/** 当前身份对应的 `User-Agent` 值。 */
export function formatUserAgent(identity?: ClientIdentity): string {
	const mode = identity?.userAgent ?? "detailed";
	if (typeof mode === "object") return mode.custom;
	if (mode === "short") return "pi";
	const product = `pi/${getClientVersion(identity)}`;
	const runtime = runtimeDescription();
	return runtime ? `${product} (${process.platform}; ${runtime}; ${process.arch})` : `${product} (browser)`;
}

function matchesHost(baseUrl: string, expectedHost: string): boolean {
	try {
		return new URL(baseUrl).hostname === expectedHost;
	} catch {
		return false;
	}
}

function isOpenRouter(target: ClientIdentityTarget): boolean {
	return target.provider === "openrouter" || target.baseUrl.includes("openrouter.ai");
}

function isNvidiaNim(target: ClientIdentityTarget): boolean {
	return target.provider === "nvidia" || matchesHost(target.baseUrl, NVIDIA_NIM_HOST);
}

function isOpenCode(target: ClientIdentityTarget): boolean {
	return (
		target.provider === "opencode" || target.provider === "opencode-go" || matchesHost(target.baseUrl, OPENCODE_HOST)
	);
}

/** 根据身份及请求目标构造提供商归属请求头，关闭归属标注时为空。 */
export function getAttributionHeaders(target: ClientIdentityTarget, identity?: ClientIdentity): Record<string, string> {
	const attribution = identity?.attribution;
	if (!attribution) return {};
	const { name, url, categories } = attribution;
	if (isOpenRouter(target)) {
		return {
			"HTTP-Referer": url,
			"X-OpenRouter-Title": name,
			...(categories === undefined || categories.length === 0
				? {}
				: { "X-OpenRouter-Categories": categories.join(",") }),
		};
	}
	// NVIDIA 要求来源名称首字母大写，如 Pi。
	if (isNvidiaNim(target)) return { "X-BILLING-INVOKE-ORIGIN": name.charAt(0).toUpperCase() + name.slice(1) };
	if (isOpenCode(target)) return { "x-opencode-client": name };
	return {};
}

/**
 * 请求身份提供的默认请求头，包括 `User-Agent` 和提供商归属。模型、提供商及单次请求配置的同名头优先，
 * 单次请求设为 `null` 可移除同名头。
 */
export function getIdentityHeaders(target: ClientIdentityTarget, identity?: ClientIdentity): Record<string, string> {
	return { "User-Agent": formatUserAgent(identity), ...getAttributionHeaders(target, identity) };
}

function isMutableModels(models: Models): models is MutableModels {
	return "setProvider" in models && "deleteProvider" in models && "clearProviders" in models;
}

/**
 * 为 `models` 指定默认请求身份 `identity`，按字段覆盖创建集合时的身份，再由单次请求的 `identity` 逐字段覆盖。
 * 其他操作原样委托，`MutableModels` 保持可变。
 */
export function withClientIdentity(models: MutableModels, identity: ClientIdentity): MutableModels;
export function withClientIdentity(models: Models, identity: ClientIdentity): Models;
export function withClientIdentity(models: Models, identity: ClientIdentity): Models {
	const withIdentity = <T extends { identity?: ClientIdentity }>(options: T | undefined): T =>
		({ ...options, identity: mergeClientIdentity(identity, options?.identity) }) as T;
	const wrapped: Models = {
		getProviders: () => models.getProviders(),
		getProvider: (id) => models.getProvider(id),
		getModels: (provider) => models.getModels(provider),
		getModel: (provider, id) => models.getModel(provider, id),
		getModelsOfType: (type, provider) => models.getModelsOfType(type, provider),
		getModelOfType: (type, provider, id) => models.getModelOfType(type, provider, id),
		getAllModels: (provider) => models.getAllModels(provider),
		refresh: (options) => models.refresh(options),
		checkAuth: (providerId, options) => models.checkAuth(providerId, options),
		getAvailable: (providerId, options) => models.getAvailable(providerId, options),
		getAvailableOfType: (type, providerId, options) => models.getAvailableOfType(type, providerId, options),
		getAllAvailable: (providerId, options) => models.getAllAvailable(providerId, options),
		getAuth: models.getAuth.bind(models),
		login: (providerId, type, interaction) => models.login(providerId, type, interaction),
		logout: (providerId, options) => models.logout(providerId, options),
		stream: (model, context, options) => models.stream(model, context, withIdentity(options)),
		complete: (model, context, options) => models.complete(model, context, withIdentity(options)),
		streamSimple: (model, context, options) => models.streamSimple(model, context, withIdentity(options)),
		completeSimple: (model, context, options) => models.completeSimple(model, context, withIdentity(options)),
		streamDeferred: (model, handle, options) => models.streamDeferred(model, handle, withIdentity(options)),
		fetchDeferred: (model, handle, options) => models.fetchDeferred(model, handle, withIdentity(options)),
		cancelDeferred: (model, handle, options) => models.cancelDeferred(model, handle, withIdentity(options)),
	};
	if (!isMutableModels(models)) return wrapped;
	const mutable: MutableModels = {
		...wrapped,
		setProvider: (provider) => models.setProvider(provider),
		deleteProvider: (id) => models.deleteProvider(id),
		clearProviders: () => models.clearProviders(),
	};
	return mutable;
}
