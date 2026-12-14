#!/usr/bin/env bash
# Run coding-agent separately from the other Vitest projects and the node:test suites.
set -euo pipefail

suite="${1:?usage: scripts/test-suite.sh <coding-agent|other>}"
vitest=(node node_modules/vitest/dist/cli.js --run)
case "$suite" in
	coding-agent) exec "${vitest[@]}" --project @earendil-works/pi-coding-agent ;;
	other) ;;
	*)
		echo "unknown suite: $suite" >&2
		exit 2
		;;
esac
# Every project the other suites do not run (names have no spaces).
projects=$("${vitest[@]:0:2}" list --filesOnly --json | node -e '
	let input = "";
	process.stdin.on("data", (chunk) => (input += chunk)).on("end", () => {
		const names = new Set(JSON.parse(input).map((file) => file.projectName));
		for (const name of names) if (name !== "@earendil-works/pi-coding-agent") console.log(`--project=${name}`);
	});
')
npm run test:scripts
npm run test --workspace packages/tui
# shellcheck disable=SC2086
"${vitest[@]}" $projects
