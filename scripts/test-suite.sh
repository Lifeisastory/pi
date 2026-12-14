#!/usr/bin/env bash
# 将 coding-agent 与其他 Vitest 项目及 node:test 套件分开运行。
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
# 收集其他套件未覆盖的项目，项目名称中不含空格。
projects=$("${vitest[@]:0:2}" list --filesOnly --json | node -e '
	let input = "";
	process.stdin.on("data", (chunk) => (input += chunk)).on("end", () => {
		const names = new Set(JSON.parse(input).map((file) => file.projectName));
		for (const name of names) if (name !== "@earendil-works/pi-coding-agent") console.log(`--project=${name}`);
	});
')
npm run test:scripts
# shellcheck disable=SC2086
"${vitest[@]}" $projects
