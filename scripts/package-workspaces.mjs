import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

// 严格匹配 packages/*。coding-agent/install-lock 等嵌套目录中的清单不属于工作区。
export function findPackageDirectories(root = "packages") {
	return readdirSync(root, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, "package.json")))
		.map((entry) => join(root, entry.name))
		.sort();
}
