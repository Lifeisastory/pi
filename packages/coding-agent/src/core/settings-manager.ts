import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Transport } from "@earendil-works/pi-ai";
import lockfile from "proper-lockfile";
import { getAgentDir } from "../config.ts";
import { stripBom } from "../utils/text.ts";

interface Settings {
	defaultProvider?: string;
	defaultModel?: string;
	defaultThinkingLevel?: ThinkingLevel;
	modelThinkingLevels?: Record<string, ThinkingLevel>;
	transport?: Transport;
	shellPath?: string;
	shellCommandPrefix?: string;
	images?: { autoResize?: boolean; blockImages?: boolean };
	retry?: { provider?: { timeoutMs?: number; maxRetries?: number; maxRetryDelayMs?: number } };
	httpProxy?: string;
	httpIdleTimeoutMs?: number;
	deviceId?: string;
}

// Only global settings can configure executable paths and network access.
export function loadSettings(): Settings {
	const path = join(getAgentDir(), "settings.json");
	if (!existsSync(path)) return {};
	const value = JSON.parse(stripBom(readFileSync(path, "utf8")));
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid settings in ${path}`);
	return value;
}

export function getOrCreateDeviceId(): string {
	const dir = getAgentDir();
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const path = join(dir, "settings.json");
	const release = lockfile.lockSync(path, { realpath: false });
	try {
		const settings = loadSettings();
		if (!settings.deviceId) {
			settings.deviceId = randomUUID();
			writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
		}
		return settings.deviceId;
	} finally {
		release();
	}
}
