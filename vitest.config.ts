// 将各包的 Vitest 配置注册为独立项目，使用同一进程池跨包调度，避免包之间相互等待。
// 通过 `LongestFirst` 优先执行耗时最长的文件。新包的配置应加入 `projects`。
// 每个包仍可使用自身配置独立运行。CI 通过 `scripts/test-suite.sh` 选择并行任务对应的项目。

import { availableParallelism } from "node:os";
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { defineConfig } from "vitest/config";

/**
 * 按上次运行耗时对所有项目的测试文件统一排序，耗时长的优先。
 * 没有历史耗时的新文件或从未运行的文件排在最前面，按文件从大到小排列。
 * 整个测试要等最后一个文件完成，若沿用 Vitest 默认的项目优先排序，后面项目的耗时测试可能启动太晚。
 */
class LongestFirst extends BaseSequencer {
	override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
		const { cache, config } = this.ctx;
		const ranked = files.map((spec) => {
			const key = `${spec.project.name}:${relative(config.root, spec.moduleId)}`;
			return {
				spec,
				duration: cache.getFileTestResults(key)?.duration,
				size: cache.getFileStats(key)?.size ?? 0,
			};
		});
		ranked.sort((a, b) => {
			if (a.duration !== undefined && b.duration !== undefined) return b.duration - a.duration;
			if (a.duration !== b.duration) return a.duration === undefined ? -1 : 1;
			return b.size - a.size;
		});
		return ranked.map(({ spec }) => spec);
	}
}

export default defineConfig({
	test: {
		sequence: { sequencer: LongestFirst },
		reporters: process.env.GITHUB_ACTIONS ? ["dot", "github-actions"] : ["dot"],
		silent: "passed-only",
		maxWorkers: Math.max(2, Math.round(availableParallelism() * 0.75)),
		projects: [
			"packages/agent",
			"packages/ai",
			"packages/coding-agent",
			"packages/schema",
			"packages/telemetry",
		],
	},
});
