import { formatUserAgent } from "@earendil-works/pi-ai/utils/identity";

/** Pi 自身网络请求使用的 `User-Agent`，与 pi-ai 发给提供商的详细格式一致。 */
export function getPiUserAgent(version: string): string {
	return formatUserAgent({ userAgent: "detailed", version });
}
