import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Transport } from "@earendil-works/pi-ai";
import { getAgentDir } from "../config.ts";
import { stripBom } from "../utils/text.ts";

import type { CompactionSettings } from "./compaction/engine.ts";

interface Settings {
	customPrompt?: string;
	compaction?: Partial<CompactionSettings>;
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
}

// Only global settings can configure executable paths and network access.
export function loadSettings(): Settings {
	const path = join(getAgentDir(), "settings.json");
	if (!existsSync(path)) return {};
	const value = JSON.parse(stripBom(readFileSync(path, "utf8")));
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid settings in ${path}`);
	return value;
}
