import { describe, expect, it } from "vitest";

import { detectGitCommit, detectGitCommits, detectTestRun, parseTestOutput } from "./detectors.ts";

describe("detectTestRun", () => {
  it.each([
    ["vitest run", " Tests  1 failed | 4 passed (5)", "vitest", 4, 1],
    ["pnpm exec vp test run src/a.test.ts", " Tests  3 passed (3)", "vitest", 3, null],
    ["npx jest --ci", "Tests:       2 failed, 5 passed, 7 total", "jest", 5, 2],
    ["cd web && npm test", "Tests:       5 passed, 5 total", "jest", 5, null],
    ["pnpm test", " Test Files  2 passed (2)\n      Tests  9 passed (9)", "vitest", 9, null],
    ["yarn test", "no recognizable summary", "yarn", null, null],
    ["python -m pytest -q", "==== 1 failed, 6 passed, 2 errors in 0.20s ====", "pytest", 6, 3],
    ["uv run pytest", "======= 4 passed in 0.10s =======", "pytest", 4, null],
    ["go test -v ./...", "--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.00s)", "go", 1, 1],
    [
      "cargo test",
      "test result: ok. 3 passed; 0 failed;\ntest result: FAILED. 1 passed; 2 failed;",
      "cargo",
      4,
      2,
    ],
    ["dotnet test", "Passed!  - Failed:     0, Passed:    12, Skipped:     0", "dotnet", 12, 0],
    ["bun test", " 7 pass\n 1 fail", "bun", 7, 1],
    [`bash -lc 'cd app && pnpm test'`, "Tests:  1 passed, 1 total", "jest", 1, null],
    ["CI=1 vitest", "\u001b[32m Tests \u001b[39m 2 passed (2)", "vitest", 2, null],
    ["node --test", "ℹ tests 4\nℹ suites 0\nℹ pass 3\nℹ fail 1\n", "node", 3, 1],
    ["npm test", "> node --test\n# tests 2\n# pass 2\n# fail 0\n", "node", 2, 0],
    ["npm.cmd test", "ℹ tests 1\nℹ pass 1\nℹ fail 0", "node", 1, 0],
  ])("%s", (command, output, runner, passed, failed) => {
    expect(detectTestRun(command, output)).toEqual({ runner, passed, failed });
  });

  it.each(["npm install jest", "pnpm add -D vitest", "cat vitest.config.ts", "git status", "npm run build"])(
    "ignores %s",
    (command) => {
      expect(detectTestRun(command, "")).toBeNull();
    },
  );

  it("reads counts from a known test command's output", () => {
    expect(parseTestOutput("ℹ tests 5\nℹ pass 4\nℹ fail 1\n", "task")).toEqual({
      runner: "node",
      passed: 4,
      failed: 1,
    });
    expect(parseTestOutput("nothing useful", "task")).toEqual({
      runner: "task",
      passed: null,
      failed: null,
    });
  });
});

describe("detectGitCommit", () => {
  it("reads the sha, subject and file count git prints", () => {
    expect(
      detectGitCommit(
        "git add -A && git commit -m 'Add parser'",
        "[feature/x (root-commit) 0f1e2d3] Add parser\n 1 file changed, 2 insertions(+)",
      ),
    ).toEqual({ sha: "0f1e2d3", message: "Add parser", filesChanged: 1 });
  });

  it("recognises a commit however git is invoked", () => {
    const summary = "[main 9f2c1e7] Fix add: sum, not difference\n 1 file changed, 1 insertion(+)";
    for (const command of [
      'git -c user.name="Sam Rivera" -c user.email=sam@example.test commit -m "Fix add: sum, not difference"',
      "git -c 'user.name=Sam Rivera' commit -m x",
      "git.exe commit -m x",
      "GIT.EXE commit -am x",
      '"C:\\Program Files\\Git\\cmd\\git.exe" commit -m x',
      '& "C:\\Program Files\\Git\\cmd\\git.exe" commit -m x',
      "/usr/bin/git --no-pager -C ../repo commit -m x",
      "git --git-dir=.git --work-tree=. commit --amend -m x",
      "git --work-tree . -p commit -m x",
      "GIT_AUTHOR_NAME=Sam git commit -m x",
      "git status; git commit -m 'a; b'",
    ]) {
      expect(detectGitCommit(command, summary), command).toEqual({ sha: "9f2c1e7", message: "Fix add: sum, not difference", filesChanged: 1 });
    }
    for (const command of ['git log --grep "commit"', "echo git commit", "git -c commit.gpgsign=false status", 'git config alias.ci "commit"', "gitk commit"]) {
      expect(detectGitCommit(command, summary), command).toBeNull();
    }
  });

  it("reads every commit when one command line makes several", () => {
    const output = "[main 1111111] First\n 1 file changed\n[main 2222222] Second\n 2 files changed";
    expect(detectGitCommits("git commit -m First; git commit -am Second", output)).toEqual([
      { sha: "1111111", message: "First", filesChanged: 1 },
      { sha: "2222222", message: "Second", filesChanged: 2 },
    ]);
    expect(detectGitCommits("git commit -m x", "nothing to commit, working tree clean")).toEqual([]);
  });

  it("ignores other git commands and commits it cannot read", () => {
    expect(detectGitCommit("git log -1", "[main 0f1e2d3] Add parser")).toBeNull();
    expect(detectGitCommit("git commit -m x", "nothing to commit, working tree clean")).toBeNull();
  });
});
