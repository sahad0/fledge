// The practice task library: example tasks bundled under examples/tasks, and fresh git workspaces
// copied from them. scripts/create-demo-workspace.ts uses the same copy.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

import {
  normalizeTask,
  TASK_FILE_NAME,
  TaskFile,
  type LibraryTask,
  type PracticeWorkspaceResponse,
  type TaskLibraryResponse,
} from "@fledge/core";

import { childEnv } from "./config.ts";
import { ApiError } from "./errors.ts";

const run = promisify(execFile);

/** Folders never copied into a practice workspace. */
const SKIPPED = new Set([".git", "node_modules"]);

async function gitCommitOnce(cwd: string, args: ReadonlyArray<string>): Promise<void> {
  // Identity, signing and branch are set for this command only; no git config is written.
  await run(
    "git",
    [
      "-c",
      "user.name=Fledge",
      "-c",
      "user.email=practice@fledge.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    { cwd, env: childEnv({ GIT_TERMINAL_PROMPT: "0" }), windowsHide: true },
  );
}

/**
 * Copies a task folder to `destination` (which must not exist or be empty) and makes it a git
 * repository with one commit. Skips `.git` and `node_modules`.
 */
export async function copyTaskToRepo(source: string, destination: string, message: string): Promise<string> {
  const target = resolve(destination);
  if (existsSync(target) && (await readdir(target)).length > 0) {
    throw new Error(`${target} already exists and is not empty.`);
  }
  await cp(source, target, {
    recursive: true,
    filter: (path) => !SKIPPED.has(basename(path)),
  });
  await initRepoWithCommit(target, message);
  return target;
}

/** Makes `dir` a git repository holding its current files in one commit. No git config is written. */
export async function initRepoWithCommit(dir: string, message: string): Promise<void> {
  await gitCommitOnce(dir, ["init", "--quiet"]);
  await gitCommitOnce(dir, ["add", "-A"]);
  await gitCommitOnce(dir, ["commit", "--quiet", "-m", message]);
}

async function readLibraryTask(dir: string): Promise<LibraryTask["task"]> {
  let text: string;
  try {
    text = await readFile(join(dir, TASK_FILE_NAME), "utf8");
  } catch {
    throw new Error(`No ${TASK_FILE_NAME}.`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new Error(`${TASK_FILE_NAME} is not valid JSON.`);
  }
  const parsed = TaskFile.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue === undefined || issue.path.length === 0 ? "" : ` at ${issue.path.join(".")}`;
    throw new Error(`${TASK_FILE_NAME} does not match the task format${where}: ${issue?.message ?? "invalid"}.`);
  }
  return normalizeTask(parsed.data);
}

/**
 * Every valid task under `tasksDir`, sorted by folder. Read fresh on each call, so folders added
 * while the server runs appear, and half-written ones are reported instead of failing the list.
 */
export async function listLibrary(tasksDir: string): Promise<TaskLibraryResponse> {
  let folders: string[];
  try {
    folders = (await readdir(tasksDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return { tasks: [], skipped: [] };
  }
  const tasks: LibraryTask[] = [];
  const skipped: Array<{ folder: string; reason: string }> = [];
  for (const folder of folders) {
    try {
      const task = await readLibraryTask(join(tasksDir, folder));
      if (tasks.some((entry) => entry.id === task.id)) {
        skipped.push({ folder, reason: `Task id ${task.id} is already used by another folder.` });
        continue;
      }
      tasks.push({ id: task.id, folder, task });
    } catch (error) {
      skipped.push({ folder, reason: (error as Error).message });
    }
  }
  return { tasks, skipped };
}

/** A folder name from a task id: letters, digits, dot, dash and underscore only. */
export function safeFolderName(id: string): string {
  const cleaned = id.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "").slice(0, 80);
  return cleaned.length > 0 ? cleaned : "task";
}

const stamp = (date: Date) => date.toISOString().replace(/\.\d+Z$/, "").replace(/[-:]/g, "").replace("T", "-");

/**
 * Copies a library task to `<practiceDir>/<task-id>-<timestamp>` as a fresh git repository. Never
 * writes outside `practiceDir`.
 */
export async function createPracticeWorkspace(
  tasksDir: string,
  practiceDir: string,
  taskId: string,
  now = new Date(),
): Promise<PracticeWorkspaceResponse> {
  const entry = (await listLibrary(tasksDir)).tasks.find((task) => task.id === taskId);
  if (entry === undefined) throw new ApiError(404, "task_not_found", `No practice task ${taskId}.`);
  const parent = resolve(practiceDir);
  await mkdir(parent, { recursive: true });
  const base = `${safeFolderName(entry.id)}-${stamp(now)}`;
  let destination = join(parent, base);
  for (let n = 2; existsSync(destination); n += 1) destination = join(parent, `${base}-${n}`);
  const inside = relative(parent, destination);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
    throw new ApiError(400, "bad_request", "The practice folder name escapes the practice folder.");
  }
  const source = join(tasksDir, entry.folder);
  if (!(await stat(source)).isDirectory()) throw new ApiError(404, "task_not_found", `No practice task ${taskId}.`);
  try {
    await copyTaskToRepo(source, destination, `Start ${entry.id}`);
  } catch (error) {
    // Only the folder created just now, inside the practice folder.
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
  return { taskId: entry.id, workspaceRoot: destination };
}
