$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$noEnv = $false
$forwardArgs = New-Object System.Collections.Generic.List[string]

foreach ($arg in $args) {
	if ($arg -eq "--no-env") {
		$noEnv = $true
	} else {
		$forwardArgs.Add($arg)
	}
}

$savedEnv = @{}
if ($noEnv) {
	$envVarsToUnset = @(
		"ANTHROPIC_API_KEY",
		"DEEPSEEK_API_KEY",
		"ANTHROPIC_OAUTH_TOKEN",
		"OPENAI_API_KEY",
		"GEMINI_API_KEY",
		"GROQ_API_KEY",
		"CEREBRAS_API_KEY",
		"XAI_API_KEY",
		"OPENROUTER_API_KEY",
		"ZAI_API_KEY",
		"MISTRAL_API_KEY",
		"MINIMAX_API_KEY",
		"MINIMAX_CN_API_KEY",
		"AI_GATEWAY_API_KEY",
		"OPENCODE_API_KEY",
		"COPILOT_GITHUB_TOKEN",
		"GH_TOKEN",
		"GITHUB_TOKEN",
		"HF_TOKEN",
		"GOOGLE_APPLICATION_CREDENTIALS",
		"GOOGLE_CLOUD_PROJECT",
		"GCLOUD_PROJECT",
		"GOOGLE_CLOUD_LOCATION",
		"AWS_PROFILE",
		"AWS_ACCESS_KEY_ID",
		"AWS_SECRET_ACCESS_KEY",
		"AWS_SESSION_TOKEN",
		"AWS_REGION",
		"AWS_DEFAULT_REGION",
		"AWS_BEARER_TOKEN_BEDROCK",
		"AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
		"AWS_CONTAINER_CREDENTIALS_FULL_URI",
		"AWS_WEB_IDENTITY_TOKEN_FILE",
		"AZURE_OPENAI_API_KEY",
		"AZURE_OPENAI_BASE_URL",
		"AZURE_OPENAI_RESOURCE_NAME"
	)

	foreach ($name in $envVarsToUnset) {
		if (Test-Path -LiteralPath "Env:$name") {
			$savedEnv[$name] = [Environment]::GetEnvironmentVariable($name)
		}
		Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue
	}

	[Console]::Error.WriteLine("Ignoring built-in provider keys from the environment.")
}

try {
	# --import takes a module specifier, so pass the resolver as a file URL.
	$resolverUrl = ([System.Uri](Join-Path $scriptDir "packages/coding-agent/src/experimental/source-resolver.ts")).AbsoluteUri
	$cliPath = Join-Path $scriptDir "packages/coding-agent/src/cli.ts"
	& node --import $resolverUrl $cliPath @forwardArgs
	$exitCode = $LASTEXITCODE
} finally {
	foreach ($name in $savedEnv.Keys) {
		[Environment]::SetEnvironmentVariable($name, $savedEnv[$name])
	}
}
if ($exitCode -ne 0) {
	exit $exitCode
}
