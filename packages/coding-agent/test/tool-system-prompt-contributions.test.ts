import { describe, expect, test } from "vitest";
import { bashToolSystemPromptContribution, createBashTool } from "../src/core/tools/bash.ts";
import { createEditTool, editToolSystemPromptContribution } from "../src/core/tools/edit.ts";
import { createFindTool, findToolSystemPromptContribution } from "../src/core/tools/find.ts";
import { createGrepTool, grepToolSystemPromptContribution } from "../src/core/tools/grep.ts";
import { createLsTool, lsToolSystemPromptContribution } from "../src/core/tools/ls.ts";
import { createPowerShellTool, powershellToolSystemPromptContribution } from "../src/core/tools/powershell.ts";
import { createReadTool, readToolSystemPromptContribution } from "../src/core/tools/read.ts";
import { createWriteTool, writeToolSystemPromptContribution } from "../src/core/tools/write.ts";

const cases = [
	["read", readToolSystemPromptContribution, createReadTool],
	["bash", bashToolSystemPromptContribution, createBashTool],
	["powershell", powershellToolSystemPromptContribution, createPowerShellTool],
	["edit", editToolSystemPromptContribution, createEditTool],
	["write", writeToolSystemPromptContribution, createWriteTool],
	["grep", grepToolSystemPromptContribution, createGrepTool],
	["find", findToolSystemPromptContribution, createFindTool],
	["ls", lsToolSystemPromptContribution, createLsTool],
] as const;

describe("built-in tool system prompt contributions", () => {
	test.each(cases)(
		"keeps the %s tool definition aligned with its contribution",
		(_name, contribution, createDefinition) => {
			const definition = createDefinition("/workspace");

			expect(definition.promptSnippet).toBe(contribution.snippet);
			expect(definition.promptGuidelines ?? []).toEqual(contribution.guidelines);
		},
	);

	test.each([
		["bash", createBashTool],
		["powershell", createPowerShellTool],
	] as const)("keeps %s session-environment guidance conditional", (_name, createDefinition) => {
		const definition = createDefinition("/workspace", { exposeSessionEnvironment: false });

		expect(definition.promptGuidelines).toBeUndefined();
	});
});
