import type { ProviderEnv, ProviderHeaders } from "../types.ts";

/** 单次模型请求的认证信息。无法通过 `apiKey`、`headers` 或 `baseUrl` 表达的值归入提供商配置。 */
export interface ModelAuth {
	apiKey?: string;
	headers?: ProviderHeaders;
	baseUrl?: string;
}

/** 已保存的 API 密钥凭据。`env` 存放配置请求头所需的提供商环境变量或配置值。 */
export interface ApiKeyCredential {
	type: "api_key";
	key?: string;
	env?: ProviderEnv;
}

export type Credential = ApiKeyCredential;

/** 用于列出账户和状态的非敏感凭据元数据。 */
export interface CredentialInfo {
	providerId: string;
	type: Credential["type"];
}

/** 公开认证和凭据操作可接收取消信号。 */
export interface AuthOperationOptions {
	signal?: AbortSignal;
}
export interface CredentialStore {
	/** 读取已保存的 API 密钥配置供展示或检查状态。实际请求所需的认证信息由 `Models.getAuth()` 解析。 */
	read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined>;

	/** 列出已保存的凭据元数据，禁止解析或泄露密钥。列举期间不得执行配置中的 API 密钥命令。 */
	list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]>;

	/**
	 * 唯一的写入入口，按提供商 ID 互斥，底层存储支持时还应跨进程加锁（如文件锁）。
	 * 刷新或刷新期间登录需要基于当前凭据更新。`fn` 接收当前值，返回新凭据，返回 undefined 则保持原值。
	 * 操作完成后返回写入后的凭据，并向上传递 `fn` 抛出的异常。
	 */
	modify(
		providerId: string,
		fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined>;

	/** 移除凭据（退出登录）。实现必须与 `modify` 串行执行。 */
	delete(providerId: string, options?: AuthOperationOptions): Promise<void>;
}

/** 解析认证信息所需的环境访问接口，测试和浏览器可注入实现。 */
export interface AuthContext {
	env(name: string): Promise<string | undefined>;
	/** 检查文件是否存在，支持开头的 `~`。浏览器中始终返回 false。 */
	fileExists(path: string): Promise<boolean>;
}

/** 模型认证信息的解析结果。 */
export interface AuthResult {
	auth: ModelAuth;
	/** 从凭据和当前环境解析出的提供商专属环境变量或配置。 */
	env?: ProviderEnv;
	/** 状态界面显示的标签，如 ANTHROPIC_API_KEY 或已保存凭据。 */
	source?: string;
}

export interface AuthCheck {
	source?: string;
	type: "api_key";
}

export type AuthType = "api_key";
export interface AuthPrompt {
	type: "secret" | "text";
	message: string;
	placeholder?: string;
	signal?: AbortSignal;
}
export interface AuthInteraction {
	signal?: AbortSignal;

	prompt(prompt: AuthPrompt): Promise<string>;
}

/** 传给提供商登录实现的统一交互接口。 */
export type ProviderAuthInteraction = AuthInteraction & { signal: AbortSignal };

/**
 * API 密钥认证结合已保存的密钥、提供商环境配置和外部来源（环境变量、AWS 配置、ADC 文件）。仅依赖环境的提供商可省略 `login`。
 */
export interface ApiKeyAuth {
	/** 显示名称，如 Anthropic API 密钥。 */
	name: string;

	/** 交互式配置密钥或提供商环境。省略时仅使用环境信息。 */
	login?(interaction: ProviderAuthInteraction): Promise<ApiKeyCredential>;

	/**
	 * 可选的无副作用可用性检查。`resolve()` 可能执行命令或进行其他请求期操作时应实现此接口。
	 * 省略时 Models 通过解析认证信息检查可用性。
	 */
	check?(input: {
		ctx: AuthContext;
		credential?: ApiKeyCredential;
		signal: AbortSignal;
	}): Promise<AuthCheck | undefined>;

	/**
	 * 按字段合并已保存的凭据与环境来源，例如 `credential.key ?? env("...")`、`credential.env?.NAME ?? env("...")`。返回 undefined 表示尚未配置。
	 * 先按提供商解析认证信息，再为特定模型准备端点。
	 */
	resolve(input: {
		ctx: AuthContext;
		credential?: ApiKeyCredential;
		signal: AbortSignal;
	}): Promise<AuthResult | undefined>;
}
export interface ProviderAuth {
	apiKey?: ApiKeyAuth;
}
