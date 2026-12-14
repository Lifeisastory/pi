import { parseArgs as parseOptions } from "node:util";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

export interface Args {
	provider?: string;
	model?: string;
}

const VALID_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export function isValidThinkingLevel(level: string): level is ThinkingLevel {
	return VALID_THINKING_LEVELS.includes(level as ThinkingLevel);
}

export function parseArgs(args: string[]): Args {
	return parseOptions({ args, options: { model: { type: "string" }, provider: { type: "string" } } }).values;
}
