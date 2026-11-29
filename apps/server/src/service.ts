import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  detectGitCommits,
  runsGitCommit,
  detectTestRun,
  eventInput,
  normalizeTask,
  parseTestOutput,
  PINNED_WITNESS_KEYS,
  TASK_FILE_NAME,
  TaskFile,
  type CandidateNote,
  type CreateNoteRequest,
  type CreateSessionRequest,
  type InspectWorkspaceResponse,
  type ReportBundle,
  type UpdateNoteRequest,
  type WorkspaceProblem,
  type CreateTerminalRequest,
  type EventInput,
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
import { buildReport, inspectBundle, type TrustKeys } from "./bundle.ts";
import { RoomEngine, type RoomEngineOptions } from "./room/engine.ts";
import { claudeHookSettings } from "./claude.ts";
import type { ServerConfig } from "./config.ts";
import { ApiError, sessionEnded } from "./errors.ts";
import { currentBranch, headSha, isInsideWorkTree, listWorkspaceFiles } from "./git.ts";
import { Recorder } from "./recorder.ts";
import type { Store } from "./store.ts";
import type { TerminalManager } from "./terminals.ts";
import { integrateShell, type FinishedCommand, type IntegratedShell } from "./shellIntegration.ts";
import { runTestCommand } from "./testRunner.ts";
import { defaultShell, findExecutable, launchCommand, TOOL_SPECS } from "./tools.ts";
import { buildTree, decodeText, MAX_FILE_BYTES, resolveInside } from "./workspace.ts";

const DEFAULT_COLS = 120;
const DEFAULT_ROWS = 32;

const workspaceNotFound = (root: string) => new ApiError(400, "workspace_not_found", `${root} is not a folder.`);
const notAGitRepo = (root: string) =>
  new ApiError(
    400,
    "not_a_git_repo",
    `${root} is not inside a git repository. Fledge reads changes from git; run "git init" there first.`,
  );

/** Session operations shared by the HTTP API and the MCP tools. */
export class FledgeService {
  readonly store: Store;
  readonly recorder: Recorder;
  readonly terminals: TerminalManager;
  readonly #config: ServerConfig;
  /** The origin hooks post to; set once the server listens. */
  origin = "";

  /** The candidate's side of a live interview room. Idle, and silent, until the user joins one. */
  readonly room: RoomEngine;

  constructor(config: ServerConfig, store: Store, terminals: TerminalManager, roomOptions: RoomEngineOptions = {}) {
    this.#config = config;
    this.store = store;
    this.terminals = terminals;
    this.recorder = new Recorder(store);
    this.room = new RoomEngine(
      {
        store,
        practiceDir: config.practiceDir,
        version: config.version,
        createSession: (request) => this.createSession(request),
        endSession: (id, reason) => this.#endNow(id, reason),
        reconcile: (id) => this.recorder.reconcile(id),
      },
      config.roomService,
      roomOptions,
    );
    // Sessions still recording from before a restart are watched again, when their folder is there.
    for (const session of store.listSessions(500)) {
      if (session.status === "recording" && existsSync(session.workspaceRoot)) this.recorder.watch(session.id, session.workspaceRoot);
    }
  }

  /** Stops watching workspaces; the server is shutting down. */
  close(): void {
    this.recorder.close();
    this.room.close();
  }

  /** Keys a witness is checked with: the pinned ones, and those of services joined on this machine. */
  trustKeys(): TrustKeys {
    return {
      pinned: PINNED_WITNESS_KEYS,
      unpinned: this.store.knownRoomKeySets().map(({ origin, keySet }) => ({ origin, keys: keySet.keys })),
    };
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

  /** What session creation would do with a folder, as data instead of an error. */
  async inspectWorkspace(path: string): Promise<InspectWorkspaceResponse> {
    const workspaceRoot = resolve(path);
    const exists = existsSync(workspaceRoot) && statSync(workspaceRoot).isDirectory();
    const isGitRepo = exists && (await isInsideWorkTree(workspaceRoot));
    const branch = isGitRepo ? await currentBranch(workspaceRoot) : null;
    let task: Task | null = null;
    let problem: WorkspaceProblem | null = null;
    try {
      if (!exists) throw workspaceNotFound(workspaceRoot);
      task = await this.#readTask(workspaceRoot);
      if (!isGitRepo) throw notAGitRepo(workspaceRoot);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      problem = {
        code: error.code as WorkspaceProblem["code"],
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      };
    }
    return { path: workspaceRoot, exists, isGitRepo, branch, task, problem };
  }

  async createSession(request: CreateSessionRequest): Promise<SessionDetail> {
    const workspaceRoot = resolve(request.workspaceRoot);
    if (!existsSync(workspaceRoot) || !statSync(workspaceRoot).isDirectory()) {
      throw workspaceNotFound(workspaceRoot);
    }
    if (!(await isInsideWorkTree(workspaceRoot))) throw notAGitRepo(workspaceRoot);
    // Snapshotted here, so later edits to the task file cannot change which tests run.
    const task = await this.#readTask(workspaceRoot);
    const startHead = await headSha(workspaceRoot);
    const branch = await currentBranch(workspaceRoot);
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
        branch,
        hookToken: randomBytes(32).toString("base64url"),
      },
      { title, workspaceRoot, provider, model, task: task === null ? null : (JSON.parse(JSON.stringify(task)) as Json), headSha: startHead },
    );
    await this.recorder.snapshotStart(id, workspaceRoot);
    this.recorder.watch(id, workspaceRoot);
    return this.store.requireSession(id);
  }

  async endSession(id: string, reason = "user"): Promise<SessionDetail> {
    const session = this.store.requireSession(id);
    if (session.status === "ended") return session;
    // Ending a live room's session is leaving the room: the room records its end first.
    if (await this.room.endingSession(id)) return this.store.requireSession(id);
    return this.#endNow(id, reason);
  }

  async #endNow(id: string, reason: string): Promise<SessionDetail> {
    const session = this.store.requireSession(id);
    if (session.status === "ended") return session;
    this.terminals.killSession(id);
    return this.recorder.endSession(id, reason);
  }

  report(id: string): Promise<Report> {
    const session = this.store.requireSession(id);
    return buildReport(session, this.store.allEvents(id), this.store.listNotes(id), {
      witness: this.store.roomWitness(id) ?? undefined,
      keys: this.trustKeys(),
    });
  }

  /**
   * Deletes an ended session and everything Fledge stored for it. The workspace is the user's and
   * is never touched.
   */
  async deleteSession(id: string): Promise<void> {
    const session = this.store.requireSession(id);
    if (session.status === "recording") {
      throw new ApiError(409, "session_recording", `Session ${id} is still recording; end it before deleting it.`);
    }
    this.terminals.forgetSession(id);
    this.room.forgetSessions([id]);
    this.recorder.unwatch(id);
    this.store.deleteSessions([id]);
    await rm(join(this.#config.home, "sessions", id), { recursive: true, force: true, maxRetries: 3 });
  }

  /** Deletes every session, recording or not, and all session files. Practice folders stay. */
  async deleteAll(): Promise<number> {
    const ids = this.store.allSessionIds();
    for (const id of ids) this.terminals.forgetSession(id);
    this.room.forgetSessions(ids);
    for (const id of ids) this.recorder.unwatch(id);
    this.store.deleteSessions(ids);
    await rm(join(this.#config.home, "sessions"), { recursive: true, force: true, maxRetries: 3 });
    return ids.length;
  }

  /** One JSON document with everything an interviewer needs to open and verify the session. */
  async bundle(id: string): Promise<ReportBundle> {
    // The absolute path names the OS user and means nothing on the interviewer's machine.
    const stored = this.store.requireSession(id);
    const session: SessionDetail = { ...stored, workspaceRoot: stored.workspaceName };
    const events = this.store.allEvents(id);
    const notes = this.store.listNotes(id);
    // Only a session recorded in a room has a witness section; any other bundle is as before.
    const witness = this.store.roomWitness(id);
    return {
      format: BUNDLE_FORMAT,
      formatVersion: BUNDLE_FORMAT_VERSION,
      exportedAt: new Date().toISOString(),
      session,
      events,
      report: await buildReport(session, events, notes, { witness: witness ?? undefined, keys: this.trustKeys() }),
      notes,
      headHash: events.at(-1)?.hash ?? null,
      ...(witness === null ? {} : { witness }),
    };
  }

  /** Checks a bundle someone sent, its witness section with the keys this copy trusts. Stores nothing. */
  inspectBundle(body: unknown) {
    return inspectBundle(body, this.trustKeys());
  }

  listNotes(sessionId: string): CandidateNote[] {
    this.store.requireSession(sessionId);
    return this.store.listNotes(sessionId);
  }

  #checkSeq(sessionId: string, seq: number | null | undefined): void {
    if (seq !== null && seq !== undefined && !this.store.hasEvent(sessionId, seq)) {
      throw new ApiError(400, "bad_request", `Session ${sessionId} has no event ${seq}.`);
    }
  }

  #requireNote(sessionId: string, noteId: string): CandidateNote {
    this.store.requireSession(sessionId);
    const note = this.store.getNote(sessionId, noteId);
    if (note === null) throw new ApiError(404, "note_not_found", `No note ${noteId}.`);
    return note;
  }

  /** Notes are the candidate's right of reply, so they stay open after the session ends. */
  addNote(sessionId: string, request: CreateNoteRequest): CandidateNote {
    this.store.requireSession(sessionId);
    this.#checkSeq(sessionId, request.seq);
    const now = new Date().toISOString();
    return this.store.insertNote({
      id: randomUUID(),
      sessionId,
      seq: request.seq ?? null,
      text: request.text,
      createdAt: now,
      updatedAt: now,
    });
  }

  updateNote(sessionId: string, noteId: string, request: UpdateNoteRequest): CandidateNote {
    const note = this.#requireNote(sessionId, noteId);
    this.#checkSeq(sessionId, request.seq);
    return this.store.updateNote({
      ...note,
      text: request.text ?? note.text,
      seq: request.seq === undefined ? note.seq : request.seq,
      updatedAt: new Date().toISOString(),
    });
  }

  deleteNote(sessionId: string, noteId: string): CandidateNote {
    const note = this.#requireNote(sessionId, noteId);
    this.store.deleteNote(sessionId, noteId);
    return note;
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

  /** Per terminal, so each hook names the terminal it came from. */
  async #claudeSettingsFile(sessionId: string, terminalId: string): Promise<string> {
    const dir = join(this.#config.home, "sessions", sessionId);
    await mkdir(dir, { recursive: true });
    const file = join(dir, `claude-settings-${terminalId}.json`);
    const url = `${this.origin}/hooks/claude/${this.store.hookToken(sessionId)}/${terminalId}`;
    await writeFile(file, JSON.stringify(claudeHookSettings(url), null, 2), "utf8");
    return file;
  }

  async createTerminal(sessionId: string, request: CreateTerminalRequest): Promise<TerminalInfo> {
    const session = this.store.requireSession(sessionId);
    if (session.status === "ended") throw sessionEnded(sessionId);
    const spec = TOOL_SPECS.find((entry) => entry.kind === request.kind)!;
    const terminalId = randomUUID();
    let file: string;
    let args: string[] | string;
    let shell: IntegratedShell | null = null;
    if (spec.executable === null) {
      shell = await integrateShell(defaultShell(), join(this.#config.home, "sessions", sessionId, `shell-${terminalId}`));
      ({ file, args } = shell);
    } else {
      const executable = findExecutable(spec.executable);
      if (executable === null) {
        throw new ApiError(400, "tool_not_installed", `${spec.label} (${spec.executable}) is not installed or not on PATH.`);
      }
      const extra = request.kind === "claude" ? ["--settings", await this.#claudeSettingsFile(sessionId, terminalId)] : [];
      ({ file, args } = launchCommand(executable, extra));
    }
    const info = this.terminals.start({
      id: terminalId,
      sessionId,
      kind: request.kind,
      title: spec.label,
      cwd: session.workspaceRoot,
      file,
      args,
      cols: request.cols ?? DEFAULT_COLS,
      rows: request.rows ?? DEFAULT_ROWS,
      ...(shell === null
        ? {}
        : {
            env: shell.env,
            capture: {
              nonce: shell.nonce,
              onCommand: (terminal, command) => void this.#recordShellCommand(terminal, command),
            },
          }),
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
            terminalId: info.id,
          },
        }),
      ]);
    } catch (error) {
      this.terminals.kill(info.id);
      throw error;
    }
    return info;
  }

  /** A command the candidate typed in a shell tab, and what the detectors make of it. */
  async #recordShellCommand(terminal: TerminalInfo, command: FinishedCommand): Promise<void> {
    const sessionId = terminal.sessionId;
    const base = {
      session: sessionId,
      ts: new Date(command.finishedAt).toISOString(),
      source: "user" as const,
      provider: null,
    };
    const itemId = randomUUID();
    const failed = command.exitCode !== 0;
    const inputs: EventInput[] = [
      eventInput("command.run", {
        ...base,
        data: {
          itemId,
          command: command.command,
          exitCode: command.exitCode,
          failed,
          durationMs: Math.max(0, command.finishedAt - command.startedAt),
          output: command.output,
          terminalId: terminal.id,
        },
      }),
    ];
    const testRun = detectTestRun(command.command, command.output);
    if (testRun !== null) {
      inputs.push(
        eventInput("test.run", {
          ...base,
          data: {
            itemId,
            command: command.command,
            passed: testRun.passed,
            failed: testRun.failed,
            ok: testRun.failed !== null ? testRun.failed === 0 && !failed : !failed,
            runner: testRun.runner,
            origin: "user",
            terminalId: terminal.id,
          },
        }),
      );
    }
    // Every commit git reported, however it was invoked. The exit code is the whole line's, so a
    // line that committed and then failed still made its commits. Checked against the log only
    // when its turn comes, after earlier work for the session.
    const commits = detectGitCommits(command.command, command.output);
    const build = () => {
      const claimKeys: string[] = [];
      const all = [...inputs];
      for (const commit of commits) {
        if (this.store.hasCommit(sessionId, commit.sha)) continue;
        claimKeys.push(this.store.commitKey(sessionId, commit.sha));
        all.push(
          eventInput("git.commit", {
            ...base,
            data: { sha: commit.sha, message: commit.message ?? "", filesChanged: commit.filesChanged, origin: "user", terminalId: terminal.id },
          }),
        );
      }
      return { inputs: all, claimKeys };
    };
    try {
      // A shell tab does not always deliver all of a command's output before it reports the
      // command finished, so a commit's summary line can be missing. HEAD is checked after every
      // command; when this line ran `git commit`, what HEAD gained meanwhile is this command's.
      const attribution = runsGitCommit(command.command)
        ? { origin: "user" as const, source: "user" as const, provider: null, terminalId: terminal.id, ts: base.ts }
        : null;
      await this.recorder.recordCommand(sessionId, build, attribution);
    } catch (error) {
      console.error(error);
    }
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
