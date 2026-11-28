import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import {
  detectTestRun,
  eventInput,
  normalizeTask,
  parseTestOutput,
  scoreSession,
  TASK_FILE_NAME,
  TaskFile,
  type CreateSessionRequest,
  type CreateTerminalRequest,
  type FileContentResponse,
  type FileTreeResponse,
  type Json,
  type Report,
  type SessionDetail,
  type Task,
  type TerminalInfo,
  type TestOrigin,
  type TestRunResponse,
} from "@fledge/core";
import { findChainBreak } from "@fledge/core/node";

import { claudeHookSettings } from "./claude.ts";
import type { ServerConfig } from "./config.ts";
import { ApiError, sessionEnded } from "./errors.ts";
import { headSha, isInsideWorkTree, listWorkspaceFiles } from "./git.ts";
import { Recorder } from "./recorder.ts";
import { toSummary, type Store } from "./store.ts";
import type { TerminalManager } from "./terminals.ts";
import { runTestCommand } from "./testRunner.ts";
import { defaultShell, findExecutable, launchCommand, TOOL_SPECS } from "./tools.ts";
import { buildTree, decodeText, MAX_FILE_BYTES, resolveInside } from "./workspace.ts";

const DEFAULT_COLS = 120;
const DEFAULT_ROWS = 32;

/** Session operations shared by the HTTP API and the MCP tools. */
export class FledgeService {
  readonly store: Store;
  readonly recorder: Recorder;
  readonly terminals: TerminalManager;
  readonly #config: ServerConfig;
  /** The origin hooks post to; set once the server listens. */
  origin = "";

  constructor(config: ServerConfig, store: Store, terminals: TerminalManager) {
    this.#config = config;
    this.store = store;
    this.terminals = terminals;
    this.recorder = new Recorder(store);
  }

  async #readTask(workspaceRoot: string): Promise<Task | null> {
    let text: string;
    try {
      text = await readFile(join(workspaceRoot, TASK_FILE_NAME), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new ApiError(400, "invalid_task", `${TASK_FILE_NAME} could not be read.`);
    }
    let json: unknown;
    try {
      json = JSON.parse(text.replace(/^﻿/, ""));
    } catch {
      throw new ApiError(400, "invalid_task", `${TASK_FILE_NAME} is not valid JSON.`);
    }
    const parsed = TaskFile.safeParse(json);
    if (!parsed.success) {
      throw new ApiError(400, "invalid_task", `${TASK_FILE_NAME} does not match the task format.`, parsed.error.issues);
    }
    return normalizeTask(parsed.data);
  }

  async createSession(request: CreateSessionRequest): Promise<SessionDetail> {
    const workspaceRoot = resolve(request.workspaceRoot);
    if (!existsSync(workspaceRoot) || !statSync(workspaceRoot).isDirectory()) {
      throw new ApiError(400, "workspace_not_found", `${workspaceRoot} is not a folder.`);
    }
    if (!(await isInsideWorkTree(workspaceRoot))) {
      throw new ApiError(
        400,
        "not_a_git_repo",
        `${workspaceRoot} is not inside a git repository. Fledge reads changes from git; run "git init" there first.`,
      );
    }
    // Snapshotted here, so later edits to the task file cannot change which tests run.
    const task = await this.#readTask(workspaceRoot);
    const startHead = await headSha(workspaceRoot);
    const id = randomUUID();
    const title = request.title ?? task?.title ?? basename(workspaceRoot);
    const provider = request.provider ?? null;
    const model = request.model ?? null;
    this.store.createSession(
      {
        id,
        title,
        workspaceRoot,
        provider,
        model,
        createdAt: new Date().toISOString(),
        task,
        startHead,
        hookToken: randomBytes(32).toString("base64url"),
      },
      { title, workspaceRoot, provider, model, task: task === null ? null : (JSON.parse(JSON.stringify(task)) as Json), headSha: startHead },
    );
    await this.recorder.snapshotStart(id, workspaceRoot);
    return this.store.requireSession(id);
  }

  async endSession(id: string, reason = "user"): Promise<SessionDetail> {
    const session = this.store.requireSession(id);
    if (session.status === "ended") return session;
    this.terminals.killSession(id);
    return this.recorder.endSession(id, reason);
  }

  report(id: string): Report {
    const session = this.store.requireSession(id);
    const events = this.store.allEvents(id);
    return {
      ...scoreSession(toSummary(session), events),
      chain: { checked: events.length, firstBrokenSeq: findChainBreak(events) },
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * Runs the snapshotted task's test command and records a `test.run`. The UI (origin `app`)
   * may only run tests while recording; an MCP reviewer may also run them after the end, and
   * then the result is returned but not logged (seq null).
   */
  async runTests(id: string, origin: Extract<TestOrigin, "app" | "mcp">): Promise<TestRunResponse> {
    const session = this.store.requireSession(id);
    if (origin === "app" && session.status === "ended") throw sessionEnded(id);
    if (session.task === null) {
      throw new ApiError(400, "no_task", `The session's workspace had no ${TASK_FILE_NAME} at start.`);
    }
    const command = session.task.testCommand;
    if (command === null) throw new ApiError(400, "no_test_command", "The session's task defines no testCommand.");
    const result = await runTestCommand(command, session.workspaceRoot);
    const counts = detectTestRun(command, result.output) ?? parseTestOutput(result.output, "task");
    const ok = !result.timedOut && result.exitCode === 0;
    let seq: number | null = null;
    if (this.store.getSession(id)?.status === "recording") {
      const [event] = this.store.append(id, [
        eventInput("test.run", {
          session: id,
          ts: new Date().toISOString(),
          source: origin === "app" ? "user" : "system",
          provider: null,
          data: {
            itemId: null,
            command,
            passed: counts.passed,
            failed: counts.failed,
            ok,
            runner: counts.runner,
            origin,
          },
        }),
      ]);
      seq = event?.seq ?? null;
    }
    return { ...result, ok, passed: counts.passed, failed: counts.failed, runner: counts.runner, seq };
  }

  async #claudeSettingsFile(sessionId: string): Promise<string> {
    const dir = join(this.#config.home, "sessions", sessionId);
    await mkdir(dir, { recursive: true });
    const file = join(dir, "claude-settings.json");
    const url = `${this.origin}/hooks/claude/${this.store.hookToken(sessionId)}`;
    await writeFile(file, JSON.stringify(claudeHookSettings(url), null, 2), "utf8");
    return file;
  }

  async createTerminal(sessionId: string, request: CreateTerminalRequest): Promise<TerminalInfo> {
    const session = this.store.requireSession(sessionId);
    if (session.status === "ended") throw sessionEnded(sessionId);
    const spec = TOOL_SPECS.find((entry) => entry.kind === request.kind)!;
    let file: string;
    let args: string[] | string;
    if (spec.executable === null) {
      ({ file, args } = defaultShell());
    } else {
      const executable = findExecutable(spec.executable);
      if (executable === null) {
        throw new ApiError(400, "tool_not_installed", `${spec.label} (${spec.executable}) is not installed or not on PATH.`);
      }
      const extra = request.kind === "claude" ? ["--settings", await this.#claudeSettingsFile(sessionId)] : [];
      ({ file, args } = launchCommand(executable, extra));
    }
    const info = this.terminals.start({
      sessionId,
      kind: request.kind,
      title: spec.label,
      cwd: session.workspaceRoot,
      file,
      args,
      cols: request.cols ?? DEFAULT_COLS,
      rows: request.rows ?? DEFAULT_ROWS,
    });
    try {
      this.store.append(sessionId, [
        eventInput("tool.call", {
          session: sessionId,
          ts: info.createdAt,
          source: "user",
          provider: spec.kind === "shell" ? null : spec.kind,
          data: {
            itemId: info.id,
            tool: `launch:${request.kind}`,
            kind: "other",
            input: { terminalId: info.id, kind: request.kind, title: info.title },
          },
        }),
      ]);
    } catch (error) {
      this.terminals.kill(info.id);
      throw error;
    }
    return info;
  }

  async fileTree(sessionId: string): Promise<FileTreeResponse> {
    const session = this.store.requireSession(sessionId);
    const paths = (await listWorkspaceFiles(session.workspaceRoot)).filter((path) =>
      existsSync(join(session.workspaceRoot, path)),
    );
    return { root: buildTree(paths) };
  }

  async readFile(sessionId: string, path: string): Promise<FileContentResponse> {
    const session = this.store.requireSession(sessionId);
    const { absolute, rel } = await resolveInside(session.workspaceRoot, path);
    let size: number;
    try {
      const info = await stat(absolute);
      if (!info.isFile()) throw new Error("not a file");
      size = info.size;
    } catch {
      throw new ApiError(404, "file_not_found", `No file ${rel} in the workspace.`);
    }
    if (size > MAX_FILE_BYTES) {
      throw new ApiError(413, "file_too_large", `${rel} is larger than ${MAX_FILE_BYTES} bytes.`);
    }
    const content = decodeText(await readFile(absolute));
    return { path: rel, content, size, binary: content === null };
  }
}
