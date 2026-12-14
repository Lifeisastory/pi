import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProjectContextFiles } from "../src/core/project-context.ts";

describe("Project context", () => {
	let tempDir: string;
	let agentDir: string;
	let cwd: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `rl-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		agentDir = join(tempDir, "agent");
		cwd = join(tempDir, "project");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(cwd, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	describe("loadProjectContextFiles - same file through different paths", () => {
		// https://github.com/earendil-works/pi/issues/12534
		it("should load the global context once when the agent dir is a symlink to an ancestor", () => {
			const sharedDir = join(tempDir, "shared");
			const projectDir = join(sharedDir, "project");
			const linkedAgentDir = join(tempDir, "linked-agent");
			mkdirSync(projectDir, { recursive: true });
			writeFileSync(join(sharedDir, "AGENTS.md"), "shared instructions");
			symlinkSync(sharedDir, linkedAgentDir, "dir");

			const files = loadProjectContextFiles({ cwd: projectDir, agentDir: linkedAgentDir });

			expect(files.map((f) => f.path)).toEqual([join(linkedAgentDir, "AGENTS.md")]);
		});

		// https://github.com/earendil-works/pi/issues/8116
		it("should load an ancestor context once when it symlinks to the global file", () => {
			writeFileSync(join(agentDir, "AGENTS.md"), "global instructions");
			symlinkSync(join(agentDir, "AGENTS.md"), join(cwd, "AGENTS.md"));

			const files = loadProjectContextFiles({ cwd, agentDir });

			expect(files.map((f) => f.path)).toEqual([join(agentDir, "AGENTS.md")]);
		});

		// https://github.com/earendil-works/pi/issues/13004
		it.runIf(process.platform === "win32")(
			"should load the global context once when the agent dir differs from disk only in casing",
			() => {
				const demoDir = join(tempDir, "Demo");
				const projectDir = join(demoDir, "proj");
				mkdirSync(projectDir, { recursive: true });
				writeFileSync(join(demoDir, "AGENTS.md"), "demo instructions");

				const files = loadProjectContextFiles({ cwd: projectDir, agentDir: join(tempDir, "demo") });

				expect(files.map((f) => f.content)).toEqual(["demo instructions"]);
			},
		);

		it("should keep distinct files with identical content", () => {
			writeFileSync(join(agentDir, "AGENTS.md"), "same instructions");
			writeFileSync(join(cwd, "AGENTS.md"), "same instructions");

			const files = loadProjectContextFiles({ cwd, agentDir });

			expect(files.map((f) => f.path)).toEqual([join(agentDir, "AGENTS.md"), join(cwd, "AGENTS.md")]);
		});
	});

	describe("loadProjectContextFiles - nested worktree dedup", () => {
		// 模拟链接工作树的目录布局，无需 Git 程序。
		// 主仓库的 `.git/worktrees/<name>/` 保存 `HEAD` 和指回主仓库 `.git` 的 `commondir`。
		// 工作树根目录的 `.git` 是文件，其中的 `gitdir:` 指向上述目录。
		const linkWorktree = (mainDir: string, worktreeDir: string, name: string) => {
			const gitDir = join(mainDir, ".git", "worktrees", name);
			mkdirSync(gitDir, { recursive: true });
			// 按 Git 的实际布局，主仓库的 `.git` 是包含 HEAD 的真实目录。
			writeFileSync(join(mainDir, ".git", "HEAD"), "ref: refs/heads/main\n");
			writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/feat\n");
			// commondir 相对于工作树的 gitdir 解析，指向主仓库的 .git。
			writeFileSync(join(gitDir, "commondir"), "../..");
			writeFileSync(join(worktreeDir, ".git"), `gitdir: ${gitDir}\n`);
		};

		// 主仓库位于 <tempDir>/outer/main，链接工作树位于 main/worktrees/feat。
		// 各用例只写入自身需要的 AGENTS.md。
		const setupNestedWorktree = () => {
			const outer = join(tempDir, "outer");
			const main = join(outer, "main");
			const worktree = join(main, "worktrees", "feat");
			const worktreeSrc = join(worktree, "src");
			mkdirSync(worktreeSrc, { recursive: true });
			linkWorktree(main, worktree, "feat");
			return { outer, main, worktree, worktreeSrc };
		};

		it("should skip the main repo's duplicate when the worktree root has its own context", () => {
			const { main, worktree, worktreeSrc } = setupNestedWorktree();
			writeFileSync(join(main, "AGENTS.md"), "main repo instructions");
			writeFileSync(join(worktree, "AGENTS.md"), "worktree instructions");

			const files = loadProjectContextFiles({ cwd: worktreeSrc, agentDir });

			expect(files.map((f) => f.content)).toEqual(["worktree instructions"]);
		});

		// https://github.com/earendil-works/pi/issues/10681
		it("should load the worktree's context once when it symlinks to the main repo's file", () => {
			const { main, worktree, worktreeSrc } = setupNestedWorktree();
			writeFileSync(join(main, "AGENTS.md"), "main repo instructions");
			symlinkSync(join(main, "AGENTS.md"), join(worktree, "AGENTS.md"));

			const files = loadProjectContextFiles({ cwd: worktreeSrc, agentDir });

			expect(files.map((f) => f.path)).toEqual([join(worktree, "AGENTS.md")]);
		});

		it("should skip the main repo's duplicate when the main repo's file is a symlink", () => {
			const { outer, main, worktree, worktreeSrc } = setupNestedWorktree();
			const shared = join(outer, "shared-agents.md");
			writeFileSync(shared, "shared instructions");
			symlinkSync(shared, join(main, "AGENTS.md"));
			symlinkSync(shared, join(worktree, "AGENTS.md"));

			const files = loadProjectContextFiles({ cwd: worktreeSrc, agentDir });

			expect(files.map((f) => f.path)).toEqual([join(worktree, "AGENTS.md")]);
		});

		it("should still inherit the main repo's context when the worktree root has none", () => {
			const { main, worktreeSrc } = setupNestedWorktree();
			writeFileSync(join(main, "AGENTS.md"), "main repo instructions");

			const files = loadProjectContextFiles({ cwd: worktreeSrc, agentDir });

			expect(files.map((f) => f.content)).toEqual(["main repo instructions"]);
		});

		it("should only skip the same filename, not a differently named context file", () => {
			// 仓库跟踪 CLAUDE.md，工作树另加 AGENTS.md，loadContextFileFromDir 优先读取后者。
			// 主仓库的 CLAUDE.md 并未重复加载，若跳过则会完全丢失其内容。
			const { main, worktree, worktreeSrc } = setupNestedWorktree();
			writeFileSync(join(main, "CLAUDE.md"), "main repo instructions");
			writeFileSync(join(worktree, "AGENTS.md"), "worktree instructions");

			const files = loadProjectContextFiles({ cwd: worktreeSrc, agentDir });

			expect(files.map((f) => f.content)).toEqual(["main repo instructions", "worktree instructions"]);
		});

		it("should NOT skip the container's context in a bare layout (proj/.bare + proj/main)", () => {
			// `git clone --bare proj/.bare` 后执行 `git worktree add ../main`，
			// commondir 为 `../..`，因此 dirname(commonGitDir) 是普通目录 `proj`。它不跟踪文件，
			// 其 AGENTS.md 与工作树的不同。下面模拟 Git 在这种情况下创建的布局。
			const proj = join(tempDir, "proj");
			const bare = join(proj, ".bare");
			const worktree = join(proj, "main");
			const worktreeGitDir = join(bare, "worktrees", "main");
			mkdirSync(worktreeGitDir, { recursive: true });
			mkdirSync(worktree, { recursive: true });
			writeFileSync(join(bare, "HEAD"), "ref: refs/heads/main\n");
			writeFileSync(join(worktreeGitDir, "HEAD"), "ref: refs/heads/main\n");
			writeFileSync(join(worktreeGitDir, "commondir"), "../..");
			writeFileSync(join(worktree, ".git"), `gitdir: ${worktreeGitDir}\n`);
			writeFileSync(join(proj, "AGENTS.md"), "container instructions");
			writeFileSync(join(worktree, "AGENTS.md"), "worktree instructions");

			const files = loadProjectContextFiles({ cwd: worktree, agentDir });

			expect(files.map((f) => f.content)).toEqual(["container instructions", "worktree instructions"]);
		});

		it("should keep loading ancestors above the main repo", () => {
			const { outer, main, worktree, worktreeSrc } = setupNestedWorktree();
			writeFileSync(join(outer, "AGENTS.md"), "outer instructions");
			writeFileSync(join(main, "AGENTS.md"), "main repo instructions");
			writeFileSync(join(worktree, "AGENTS.md"), "worktree instructions");

			const files = loadProjectContextFiles({ cwd: worktreeSrc, agentDir });

			// 只忽略主仓库根目录中重复的文件，保留其上级无关目录中的指令。
			expect(files.map((f) => f.content)).toEqual(["outer instructions", "worktree instructions"]);
		});

		it("should NOT skip anything for a sibling worktree (main repo is not an ancestor)", () => {
			// git worktree add ../feat 会在主仓库旁创建同级工作树，不会出现重复文件。更上层目录与主仓库无关。
			const outer = join(tempDir, "outer");
			const main = join(outer, "main");
			const sib = join(outer, "sib-feat");
			const sibSrc = join(sib, "src");
			mkdirSync(sibSrc, { recursive: true });
			mkdirSync(main, { recursive: true });
			writeFileSync(join(outer, "AGENTS.md"), "outer instructions");
			writeFileSync(join(sib, "AGENTS.md"), "sibling worktree instructions");
			linkWorktree(main, sib, "sib");

			const files = loadProjectContextFiles({ cwd: sibSrc, agentDir });

			expect(files.map((f) => f.content)).toEqual(["outer instructions", "sibling worktree instructions"]);
		});

		it("should NOT skip the superproject's context from inside a submodule", () => {
			// 子模块的 `.git` 文件也采用 `gitdir:` 格式，但其 gitdir 没有 commondir，
			// 因此会解析到 `.git/modules` 下，不可能是 cwd 的上级目录。
			const sup = join(tempDir, "super");
			const sub = join(sup, "vendor", "lib");
			const subSrc = join(sub, "src");
			mkdirSync(subSrc, { recursive: true });
			writeFileSync(join(sup, "AGENTS.md"), "superproject instructions");
			writeFileSync(join(sub, "AGENTS.md"), "submodule instructions");
			const subGitDir = join(sup, ".git", "modules", "vendor", "lib");
			mkdirSync(subGitDir, { recursive: true });
			writeFileSync(join(subGitDir, "HEAD"), "ref: refs/heads/main\n");
			writeFileSync(join(sub, ".git"), `gitdir: ${subGitDir}\n`);

			const files = loadProjectContextFiles({ cwd: subSrc, agentDir });

			expect(files.map((f) => f.content)).toEqual(["superproject instructions", "submodule instructions"]);
		});

		it("should keep climbing past an ordinary repo root", () => {
			const outer = join(tempDir, "outer");
			const repo = join(outer, "repo");
			const leaf = join(repo, "src");
			mkdirSync(leaf, { recursive: true });
			mkdirSync(join(repo, ".git"), { recursive: true });
			writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
			writeFileSync(join(outer, "AGENTS.md"), "outer instructions");
			writeFileSync(join(repo, "AGENTS.md"), "repo instructions");
			writeFileSync(join(leaf, "AGENTS.md"), "leaf instructions");

			const files = loadProjectContextFiles({ cwd: leaf, agentDir });

			expect(files.map((f) => f.content)).toEqual(["outer instructions", "repo instructions", "leaf instructions"]);
		});

		it("should climb normally when the gitdir: target does not exist", () => {
			const repo = join(tempDir, "corrupt");
			const src = join(repo, "src");
			mkdirSync(src, { recursive: true });
			writeFileSync(join(repo, ".git"), "gitdir: /nonexistent/path/worktrees/feat\n");
			writeFileSync(join(repo, "AGENTS.md"), "repo instructions");
			writeFileSync(join(src, "AGENTS.md"), "src instructions");

			const files = loadProjectContextFiles({ cwd: src, agentDir });

			expect(files.map((f) => f.content)).toEqual(["repo instructions", "src instructions"]);
		});
	});
});
