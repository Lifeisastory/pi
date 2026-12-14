import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Match packages/* exactly. Nested manifests such as coding-agent/install-lock are not workspaces.
export function findPackageDirectories(root = "packages") {
	return readdirSync(root, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, "package.json")))
		.map((entry) => join(root, entry.name))
		.sort();
}
