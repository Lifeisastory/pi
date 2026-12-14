import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerFauxProvider } from "@earendil-works/pi-ai/compat";

export function createHarness() {
	const tempDir = mkdtempSync(join(tmpdir(), "pi-coding-session-"));
	const faux = registerFauxProvider({ provider: "test-coding-session" });
	return {
		tempDir,
		faux,
		getModel: faux.getModel,
		setResponses: faux.setResponses,
		cleanup() {
			faux.unregister();
			rmSync(tempDir, { recursive: true, force: true });
		},
	};
}
