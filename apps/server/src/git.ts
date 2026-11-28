import { execFile } from "node:child_process";

import { childEnv } from "./config.ts";

export interface GitResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs git with arguments, never through a shell. Never throws for a non-zero exit. */
export function git(cwd: string, args: ReadonlyArray<string>, maxBuffer = 64 * 1024 * 1024): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      // Read-only for the repository's config: no pager, no fsmonitor daemon, stable paths.
      ["-c", "core.quotepath=off", "-c", "core.fsmonitor=false", "--no-pager", ...args],
      { cwd, env: childEnv({ GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" }), maxBuffer, windowsHide: true },
      (error, stdout, stderr) => {
        resolve({ ok: error === null, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

export async function isInsideWorkTree(dir: string): Promise<boolean> {
  const result = await git(dir, ["rev-parse", "--is-inside-work-tree"]);
  return result.ok && result.stdout.trim() === "true";
}

/** HEAD's commit, or null for a repository with no commits yet. */
export async function headSha(dir: string): Promise<string | null> {
  const result = await git(dir, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  const sha = result.stdout.trim();
  return result.ok && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}

/** The checked-out branch, also before the first commit; null on a detached HEAD or outside git. */
export async function currentBranch(dir: string): Promise<string | null> {
  const result = await git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = result.stdout.trim();
  return result.ok && branch.length > 0 ? branch : null;
}

/**
 * Files under `dir` that git would track: committed or untracked, minus .gitignore'd ones.
 * Paths are relative to `dir` with forward slashes. Tracked files deleted from disk are included.
 */
export async function listWorkspaceFiles(dir: string): Promise<string[]> {
  const result = await git(dir, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  if (!result.ok) return [];
  const paths = new Set(
    result.stdout
      .split("\0")
      .filter((path) => path.length > 0)
      .filter((path) => !path.split("/").some((part) => part === ".git" || part === "node_modules")),
  );
  return [...paths].sort();
}

export interface CommitInfo {
  readonly sha: string;
  readonly message: string;
  readonly filesChanged: number;
}

/** Commits reachable from `to` and not from `from`, oldest first, at most `limit`. */
export async function commitsSince(dir: string, from: string | null, to: string, limit = 100): Promise<string[]> {
  const range = from === null ? [to] : [`${from}..${to}`];
  const result = await git(dir, ["rev-list", "--reverse", `--max-count=${limit}`, ...range]);
  if (!result.ok) return [to];
  return result.stdout.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
}

export async function commitInfo(dir: string, sha: string): Promise<CommitInfo> {
  const subject = await git(dir, ["show", "-s", "--format=%s", sha]);
  const files = await git(dir, ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", sha]);
  return {
    sha,
    message: subject.stdout.trim(),
    filesChanged: files.stdout.split("\n").filter((line) => line.trim().length > 0).length,
  };
}
