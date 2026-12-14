import { completeSimple } from "@earendil-works/pi-ai/compat";
import { createSummarizer } from "./engine.ts";

export * from "./engine.ts";

export const { completeSummarization, generateSummary, generateSummaryWithUsage, compact } =
	createSummarizer(completeSimple);
