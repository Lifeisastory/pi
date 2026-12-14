import { AuthStorage, ReadOnlyAuthStorage } from "../core/auth-storage.ts";
import { applyHttpProxySettings, configureHttpDispatcher, parseHttpIdleTimeoutMs } from "../core/http-dispatcher.ts";
import { ModelRuntime } from "../core/model-runtime.ts";
import { getOrCreateDeviceId, loadSettings } from "../core/settings-manager.ts";
import { parseArgs } from "./args.ts";
import {
	type AuthCheckResult,
	checkProviderAuth,
	createAuthCheckModelRuntime,
	getProviderCredential,
} from "./auth-check.ts";
import { isAuthCommandHelp, parseAuthCommand, printAuthCommandHelp, validateAuthCommandArgs } from "./auth-command.ts";
import { runAuthLogin } from "./auth-login.ts";
import { runAuthLogout } from "./auth-logout.ts";
import { createProcessLoginTerminal } from "./auth-terminal.ts";
import { resolveCredentialForPrint } from "./credential-print.ts";

export async function runAuthCommand(args: string[], controller: AbortController): Promise<number> {
	if (isAuthCommandHelp(args)) {
		printAuthCommandHelp();
		return 0;
	}
	const login = args[1] === "login";
	const logout = args[1] === "logout";
	const command = login || logout ? undefined : parseAuthCommand(args);
	try {
		if (command?.kind === "check") {
			const parsed = parseArgs(command.args);
			const requestedAuth = validateAuthCommandArgs(parsed, command.kind);
			let result: AuthCheckResult;
			let credential: string | undefined;
			try {
				const credentials = command.noRefresh ? new ReadOnlyAuthStorage() : AuthStorage.create();
				const modelRuntime = await createAuthCheckModelRuntime(credentials);
				try {
					result = await checkProviderAuth(parsed, modelRuntime, { refresh: !command.noRefresh });
					if (command.credentials && result.status === "ready") {
						credential = await getProviderCredential(result.provider, modelRuntime, credentials, {
							refresh: !command.noRefresh,
						});
						if (!credential) {
							result = { status: "not_ready", provider: result.provider, reason: "credential_not_available" };
						}
					}
				} finally {
					await modelRuntime.dispose();
				}
			} catch {
				result = {
					status: "invalid",
					provider: requestedAuth.provider ?? requestedAuth.model!,
					reason: "invalid_state",
				};
			}
			const output = command.json
				? JSON.stringify({ ...result, ...(credential ? { credentials: credential } : {}) })
				: (credential ?? result.status);
			process.stdout.write(`${output}\n`);
			return result.status === "ready" ? 0 : result.status === "not_ready" ? 1 : 2;
		}
		const settings = loadSettings();
		applyHttpProxySettings(settings.httpProxy);
		configureHttpDispatcher(parseHttpIdleTimeoutMs(settings.httpIdleTimeoutMs));
		const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
		const modelRuntime = await ModelRuntime.create({ allowModelNetwork: false, signal });
		try {
			if (login)
				return await runAuthLogin(args.slice(2), {
					modelRuntime,
					terminal: createProcessLoginTerminal(() => controller.abort()),
					getDeviceId: getOrCreateDeviceId,
					signal: controller.signal,
				});
			if (logout)
				return await runAuthLogout(args.slice(2), {
					modelRuntime,
					terminal: { write: (line) => console.log(line), error: (line) => console.error(line) },
					signal,
				});
			if (!command) throw new Error("Missing auth command");
			const credential = await resolveCredentialForPrint(
				parseArgs(command.args),
				modelRuntime,
				command.kind,
				command.minExpiryMs,
				signal,
			);
			process.stdout.write(`${credential}\n`);
			return 0;
		} finally {
			await modelRuntime.dispose();
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		return command?.kind === "check" ? 2 : 1;
	}
}
