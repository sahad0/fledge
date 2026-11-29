import {
  diffTexts,
  scoreSession,
  type ApiErrorCode,
  type CandidateNote,
  type ChangeActor,
  type FileChange,
  type FileTreeNode,
  type FledgeEvent,
  type InspectWorkspaceResponse,
  type Json,
  type Report,
  type ReportTrust,
  type RoomView,
  type ReportBundle,
  type SessionDetail,
  type Task,
  type TerminalServerMessage,
  type ToolInfo,
} from "@fledge/core";

import type { FledgeClient } from "../api/client.ts";
import { NOTE_MAX_CHARS } from "../api/contract.ts";
import { ApiError } from "../api/errors.ts";
import type { SocketOpener } from "../api/socket.ts";
import { checkMockChain, LogBuilder } from "./logBuilder.ts";
import { MockRoom } from "./mockRoom.ts";
import { MockTerminal } from "./mockTerminal.ts";
import { PRACTICE_TASKS } from "./practice.ts";
import { INTERVIEW_FILES, ORDERS_FILES } from "./sampleFiles.ts";
import { REFUND_CLAUDE_SCREEN, REFUND_CLAUDE_TERMINAL } from "./refundScenario.ts";
import { MockStore, REFUND_SESSION_ID, type MockSession } from "./store.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const latency = () => wait(120 + Math.random() * 230);

const fail = (code: ApiErrorCode, message: string, status = 400): never => {
  throw new ApiError(code, message, status);
};

const installed = { installCommand: null, installUrl: null };
const TOOLS: ReadonlyArray<ToolInfo> = [
  { kind: "claude", label: "Claude Code", installed: true, version: "2.4.1 (Claude Code)", recorded: true, ...installed },
  { kind: "codex", label: "Codex", installed: true, version: "0.98.0", recorded: false, ...installed },
  {
    kind: "gemini",
    label: "Gemini CLI",
    installed: false,
    version: null,
    recorded: false,
    installCommand: "npm install -g @google/gemini-cli",
    installUrl: "https://github.com/google-gemini/gemini-cli",
  },
  { kind: "shell", label: "Plain shell", installed: true, version: null, recorded: false, ...installed },
];

const ORDERS_TASK: Task = PRACTICE_TASKS.find((entry) => entry.id === "orders-pagination")!.task;

/** What the problem codes say, worded as the server words them. */
function folderProblem(path: string): InspectWorkspaceResponse["problem"] {
  const lower = path.toLowerCase();
  if (lower.includes("missing")) return { code: "workspace_not_found", message: `${path} is not a folder.` };
  if (lower.includes("not-git")) return { code: "not_a_git_repo", message: `${path} is not inside a git repository. Run "git init" there first.` };
  if (lower.includes("bad-task")) return { code: "invalid_task", message: "fledge.task.json does not match the task format: timeLimitMinutes must be a number." };
  return null;
}

const SELF_RECORDED: ReportTrust = {
  level: "self-recorded",
  reasons: ["Recorded on the candidate's own machine. No third party witnessed it."],
  caveats: [],
  failure: null,
  signedBy: null,
  check: "none",
};

/** The mock's report: the shared scoring code plus the fields the server fills in. */
function reportFor(detail: SessionDetail, events: ReadonlyArray<FledgeEvent>, notes: ReadonlyArray<CandidateNote>, trust: ReportTrust | null = null): Report {
  const scored = scoreSession(detail, events);
  return {
    ...scored,
    // Self-recorded, as the server says for a session recorded outside a room; a mock room's session gets the room's trust.
    trust: trust ?? SELF_RECORDED,
    selfRecorded: (trust ?? SELF_RECORDED).level === "self-recorded",
    chain: { checked: events.length, firstBrokenSeq: null, reason: null },
    notes: [...notes],
    generatedAt: new Date().toISOString(),
  };
}

/** Compares what the server's `reportMatches` compares, minus the timestamp and notes. */
function sameReport(a: Report, b: Report): boolean {
  const pick = (report: Report) =>
    JSON.stringify([report.scoringVersion, report.overallScore, report.band, report.evidence, report.skills, report.metrics, report.keyMoments, report.toolUse]);
  return pick(a) === pick(b);
}

function isBundle(value: unknown): value is ReportBundle {
  if (value === null || typeof value !== "object") return false;
  const bundle = value as Partial<ReportBundle>;
  return bundle.format === "fledge.bundle" && Array.isArray(bundle.events) && typeof bundle.session === "object" && typeof bundle.report === "object";
}

function buildTree(paths: ReadonlyArray<string>): FileTreeNode {
  type Dir = { name: string; path: string; dirs: Map<string, Dir>; files: string[] };
  const root: Dir = { name: "", path: "", dirs: new Map(), files: [] };
  for (const path of paths) {
    const parts = path.split("/");
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      const childPath = dir.path === "" ? part : `${dir.path}/${part}`;
      let child = dir.dirs.get(part);
      if (child === undefined) {
        child = { name: part, path: childPath, dirs: new Map(), files: [] };
        dir.dirs.set(part, child);
      }
      dir = child;
    }
    dir.files.push(parts.at(-1)!);
  }
  const toNode = (dir: Dir): FileTreeNode => ({
    name: dir.name,
    path: dir.path,
    type: "dir",
    children: [
      ...[...dir.dirs.values()].sort((a, b) => a.name.localeCompare(b.name)).map(toNode),
      ...dir.files.sort().map((name) => ({ name, path: dir.path === "" ? name : `${dir.path}/${name}`, type: "file" as const })),
    ],
  });
  return toNode(root);
}

function changesOf(mock: MockSession): FileChange[] {
  const paths = [...new Set([...Object.keys(mock.before), ...Object.keys(mock.files)])].sort();
  const changes: FileChange[] = [];
  for (const path of paths) {
    const before = mock.before[path] ?? null;
    const after = mock.files[path] ?? null;
    if (before === after) continue;
    const { diff, additions, deletions } = diffTexts(path, before, after);
    const changedBy = mock.changedBy.get(path) ?? [];
    changes.push({
      path,
      status: before === null ? "added" : after === null ? "deleted" : "modified",
      additions,
      deletions,
      diff,
      binary: false,
      changedBy: [...new Set<ChangeActor>(changedBy)],
      lastChangedBy: changedBy.at(-1) ?? null,
      lastChangedAt: mock.lastChanged.get(path) ?? null,
    });
  }
  return changes;
}

function checkFolder(path: string): void {
  const problem = folderProblem(path);
  if (problem !== null) fail(problem.code, problem.message);
}

/** The mock client, plus the scripted room's dev controls. */
export type MockClient = FledgeClient & { readonly mockRoom: MockRoom };

/** The FledgeClient interface over in-memory sample data. Only bundled in mock mode. */
export function createMockClient(): MockClient {
  const store = new MockStore();
  const terminals = new Map<string, MockTerminal>();
  /** Practice workspaces made in this page, with the task each was copied from. */
  const practice = new Map<string, Task>();
  let practiceCount = 0;
  const taskAt = (path: string): Task | null => practice.get(path) ?? (path.toLowerCase().includes("no-task") ? null : ORDERS_TASK);
  const seeded = [
    new MockTerminal(store, REFUND_SESSION_ID, "claude", REFUND_CLAUDE_TERMINAL, 1, { screen: REFUND_CLAUDE_SCREEN, awaiting: "Bash" }),
    new MockTerminal(store, REFUND_SESSION_ID, "codex", "8a4d0b6e-codex", 1),
    // A shell Fledge could not hook into, so its tab says commands there are not recorded.
    new MockTerminal(store, REFUND_SESSION_ID, "shell", "c47d19e2-shell", 1, undefined, "unavailable"),
  ];
  for (const terminal of seeded) terminals.set(terminal.info.id, terminal);

  // The scripted interview room records into a session of its own, made when the candidate agrees.
  let interviews = 0;
  const room = new MockRoom({
    startSession(descriptor) {
      interviews += 1;
      const id = crypto.randomUUID();
      const workspaceRoot = `C:\\Users\\you\\Fledge\\practice\\interview-acme-robotics-${interviews}`;
      const task: Task = {
        id: `interview-${descriptor.interviewId}`,
        title: descriptor.task.title,
        instructions: descriptor.task.summary ?? descriptor.task.title,
        summary: descriptor.task.summary,
        kind: null,
        difficulty: null,
        stack: null,
        checklist: [],
        testCommand: null,
        timeLimitMinutes: descriptor.task.timeLimitMinutes,
      };
      const log = new LogBuilder(id, Date.now());
      const title = `${descriptor.company.name}: ${descriptor.task.title}`;
      log.push("session.start", "system", null, { title, workspaceRoot, provider: null, model: null, task: task as unknown as Json, headSha: "1nt3rv1" });
      const files = { ...INTERVIEW_FILES };
      store.sessions.set(id, {
        detail: {
          id,
          title,
          workspaceRoot,
          workspaceName: workspaceRoot.split("\\").at(-1)!,
          provider: null,
          agents: [],
          model: null,
          createdAt: new Date().toISOString(),
          firstActivityAt: null,
          endedAt: null,
          status: "recording",
          eventCount: 1,
          lastSeq: 0,
          hasGap: false,
          startHeadSha: "1nt3rv1",
          taskId: task.id,
          taskTitle: task.title,
          task,
          branch: "main",
        },
        log,
        before: { ...files },
        files,
        changedBy: new Map(),
        lastChanged: new Map(),
        notes: [],
      });
      return { id, workspaceRoot };
    },
    append: (id, type, data) => store.append(id, type, "room", null, data),
    lastSeq: (id) => store.sessions.get(id)?.log.events.at(-1)?.seq ?? -1,
    endSession(id, reason) {
      const mock = store.sessions.get(id);
      if (mock === undefined || mock.detail.status === "ended") return;
      for (const terminal of terminals.values()) if (terminal.info.sessionId === id) terminal.kill();
      const end = store.append(id, "session.end", "system", null, { reason });
      mock.detail = { ...mock.detail, status: "ended", endedAt: end.ts };
    },
    onEvent: (listener) => store.subscribe((event) => listener(event.session)),
  });
  const roomCall = async (call: () => Promise<RoomView>) => {
    await latency();
    return call();
  };

  const session = (id: string): MockSession => store.sessions.get(id) ?? fail("session_not_found", `No session ${id}.`, 404);
  const recording = (id: string): MockSession => {
    const mock = session(id);
    if (mock.detail.status === "ended") fail("session_ended", "The session has ended.", 409);
    return mock;
  };

  const runTests = (id: string) => {
    const mock = recording(id);
    const ownerChecked = (mock.files["api/refunds.py"] ?? "").includes("owner_id");
    const [passed, failed] = ownerChecked ? [6, 0] : [5, 1];
    const output = ownerChecked
      ? "......                                                     [100%]\n6 passed in 0.48s\n"
      : "....F.                                                     [100%]\n=================================== FAILURES ===================================\n_____________________________ test_only_owner_can_refund _____________________________\n\n    def test_only_owner_can_refund():\n>       with pytest.raises(HTTPException):\nE       Failed: DID NOT RAISE <class 'fastapi.exceptions.HTTPException'>\n\ntests/test_refunds.py:31: Failed\n=========================== short test summary info ============================\nFAILED tests/test_refunds.py::test_only_owner_can_refund\n1 failed, 5 passed in 0.52s\n";
    const event = store.append(id, "test.run", "system", null, { itemId: null, command: "pytest -q", passed, failed, ok: failed === 0, runner: "pytest", origin: "app" });
    return { ok: failed === 0, command: "pytest -q", exitCode: failed === 0 ? 0 : 1, timedOut: false, durationMs: 1480, passed, failed, runner: "pytest", output, outputTruncated: false, seq: event.seq };
  };

  const eventSocket = (id: string, afterSeq: number): SocketOpener => (handlers) => {
    let unsubscribe = () => {};
    const timer = setTimeout(() => {
      const mock = store.sessions.get(id);
      if (mock === undefined) return handlers.onClose(4404);
      handlers.onOpen();
      for (const event of mock.log.events) {
        if (event.seq > afterSeq) handlers.onMessage(JSON.stringify({ type: "event", event }));
      }
      handlers.onMessage(JSON.stringify({ type: "ready", lastSeq: mock.log.events.at(-1)?.seq ?? null }));
      unsubscribe = store.subscribe((event) => {
        if (event.session === id) handlers.onMessage(JSON.stringify({ type: "event", event }));
      });
    }, 80);
    return {
      send: () => {},
      close: () => {
        clearTimeout(timer);
        unsubscribe();
      },
    };
  };

  const terminalSocket = (terminalId: string): SocketOpener => (handlers) => {
    const terminal = terminals.get(terminalId);
    const timer = setTimeout(() => {
      if (terminal === undefined) return handlers.onClose(4404);
      handlers.onOpen();
      terminal.attach((message: TerminalServerMessage) => handlers.onMessage(JSON.stringify(message)));
    }, 60);
    return {
      send: (raw) => {
        const message = JSON.parse(raw) as { type: string; data?: string };
        if (message.type === "input" && typeof message.data === "string") terminal?.input(message.data);
      },
      close: () => {
        clearTimeout(timer);
        terminal?.detach();
      },
    };
  };

  const roomSocket = (): SocketOpener => (handlers) => {
    let unsubscribe = () => {};
    const timer = setTimeout(() => {
      handlers.onOpen();
      handlers.onMessage(JSON.stringify({ type: "room", room: room.view() }));
      unsubscribe = room.subscribe((view) => handlers.onMessage(JSON.stringify({ type: "room", room: view })));
    }, 40);
    return {
      send: () => {},
      close: () => {
        clearTimeout(timer);
        unsubscribe();
      },
    };
  };

  return {
    mode: "mock",

    async listSessions() {
      await latency();
      const all = [...store.sessions.values()].map((mock) => mock.detail);
      return { sessions: all.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
    },
    async createSession(request) {
      await latency();
      checkFolder(request.workspaceRoot);
      const task = taskAt(request.workspaceRoot);
      const id = crypto.randomUUID();
      const log = new LogBuilder(id, Date.now());
      const title = request.title ?? task?.title ?? request.workspaceRoot.split(/[\\/]/).at(-1) ?? "Session";
      log.push("session.start", "system", null, { title, workspaceRoot: request.workspaceRoot, provider: request.provider ?? null, model: null, task: task as unknown as Json, headSha: "f00d123" });
      const detail: SessionDetail = {
        id,
        title,
        workspaceRoot: request.workspaceRoot,
        workspaceName: request.workspaceRoot.split(/[\\/]+/).filter(Boolean).at(-1) ?? request.workspaceRoot,
        provider: request.provider ?? null,
        agents: [],
        model: null,
        createdAt: new Date().toISOString(),
        firstActivityAt: null,
        endedAt: null,
        status: "recording",
        eventCount: 1,
        lastSeq: 0,
        hasGap: false,
        startHeadSha: "f00d123",
        taskId: task?.id ?? null,
        taskTitle: task?.title ?? null,
        task,
        branch: "main",
      };
      store.sessions.set(id, { detail, log, before: { ...ORDERS_FILES }, files: { ...ORDERS_FILES }, changedBy: new Map(), lastChanged: new Map(), notes: [] });
      return detail;
    },
    async getSession(id) {
      await latency();
      return session(id).detail;
    },
    async endSession(id) {
      await wait(500);
      const mock = session(id);
      if (mock.detail.status === "ended") return mock.detail;
      // Ending a live room's session is leaving the room, as on the server.
      const current = room.view();
      if (current.session?.id === id && (current.phase === "live" || current.phase === "paused")) {
        await room.leave();
        return session(id).detail;
      }
      for (const terminal of terminals.values()) if (terminal.info.sessionId === id) terminal.kill();
      const end = store.append(id, "session.end", "system", null, { reason: "user" });
      mock.detail = { ...mock.detail, status: "ended", endedAt: end.ts };
      return mock.detail;
    },
    async getEvents(id, afterSeq, limit) {
      await latency();
      const events = session(id).log.events.filter((event) => event.seq > afterSeq);
      const page = events.slice(0, limit);
      return { events: page, nextAfterSeq: events.length > limit ? page.at(-1)!.seq : null };
    },
    async verify(id) {
      await latency();
      const count = session(id).log.events.length;
      return { sessionId: id, checked: count, firstBrokenSeq: null, ok: true };
    },
    async getReport(id) {
      await wait(400);
      const mock = session(id);
      return reportFor(mock.detail, mock.log.events, mock.notes, room.trustFor(id));
    },
    async inspectWorkspace(path) {
      await latency();
      const problem = folderProblem(path);
      const exists = problem?.code !== "workspace_not_found";
      const isGitRepo = exists && problem?.code !== "not_a_git_repo";
      return {
        path,
        exists,
        isGitRepo,
        branch: isGitRepo ? (path.toLowerCase().includes("detached") ? null : "main") : null,
        task: problem === null ? taskAt(path) : null,
        problem,
      };
    },
    async listLibraryTasks() {
      await latency();
      return { tasks: PRACTICE_TASKS, skipped: [] };
    },
    async createPracticeWorkspace(taskId) {
      await wait(600);
      const entry = PRACTICE_TASKS.find((candidate) => candidate.id === taskId) ?? fail("task_not_found", `No practice task ${taskId}.`, 404);
      practiceCount += 1;
      const workspaceRoot = `C:\\Users\\you\\Fledge\\practice\\${entry.id}-${practiceCount}`;
      practice.set(workspaceRoot, entry.task);
      return { taskId: entry.id, workspaceRoot };
    },
    async listNotes(id) {
      await latency();
      return { notes: [...session(id).notes] };
    },
    async addNote(id, { text, seq }) {
      await latency();
      const mock = session(id);
      const trimmed = text.trim();
      if (trimmed === "" || trimmed.length > NOTE_MAX_CHARS) fail("bad_request", "A note needs 1 to 2,000 characters.");
      if (seq != null && !mock.log.events.some((event) => event.seq === seq)) fail("bad_request", `Event ${seq} is not in this session.`);
      const now = new Date().toISOString();
      const note: CandidateNote = { id: crypto.randomUUID(), sessionId: id, seq: seq ?? null, text: trimmed, createdAt: now, updatedAt: now };
      mock.notes.push(note);
      return note;
    },
    async updateNote(id, noteId, request) {
      await latency();
      const mock = session(id);
      const index = mock.notes.findIndex((note) => note.id === noteId);
      if (index < 0) fail("note_not_found", "That note was already deleted.", 404);
      const current = mock.notes[index]!;
      const note: CandidateNote = {
        ...current,
        text: request.text?.trim() ?? current.text,
        seq: request.seq === undefined ? current.seq : request.seq,
        updatedAt: new Date().toISOString(),
      };
      mock.notes[index] = note;
      return note;
    },
    async deleteNote(id, noteId) {
      await latency();
      const mock = session(id);
      const note = mock.notes.find((candidate) => candidate.id === noteId) ?? fail("note_not_found", "That note was already deleted.", 404);
      mock.notes = mock.notes.filter((candidate) => candidate.id !== noteId);
      return note;
    },
    async getBundle(id) {
      await wait(300);
      const mock = session(id);
      const events = mock.log.events;
      return {
        format: "fledge.bundle",
        formatVersion: 1,
        exportedAt: new Date().toISOString(),
        session: mock.detail,
        events,
        report: reportFor(mock.detail, events, mock.notes, room.trustFor(id)),
        notes: [...mock.notes],
        headHash: events.at(-1)?.hash ?? null,
      };
    },
    async inspectBundle(bundle) {
      await wait(500);
      if (!isBundle(bundle)) fail("invalid_bundle", "Not a Fledge bundle.");
      const valid = bundle as ReportBundle;
      const checked = checkMockChain(valid.events, valid.headHash);
      const broken = checked.firstBrokenSeq !== null;
      const chain = {
        ...checked,
        reason: broken
          ? `Event ${checked.firstBrokenSeq} was changed, removed or reordered after it was recorded, so the log cannot be trusted and this report gives no score.`
          : null,
      };
      const computed = reportFor(valid.session, valid.events, valid.notes);
      // Like the server, a broken log carries no score in its data.
      const fresh: Report = broken
        ? { ...computed, chain, overallScore: null, band: null, skills: computed.skills.map((skill) => ({ ...skill, score: null })) }
        : { ...computed, chain };
      return {
        verified: { chainOk: chain.firstBrokenSeq === null, firstBrokenSeq: chain.firstBrokenSeq, checked: chain.checked, reportMatches: sameReport(fresh, valid.report) },
        session: valid.session,
        report: fresh,
        events: valid.events,
        notes: valid.notes,
        bundledScoringVersion: valid.report.scoringVersion,
      };
    },
    async getTools(options) {
      // A refresh looks again, which takes a moment on a real machine; nothing gets installed here.
      await (options?.refresh ? wait(900) : latency());
      return { tools: TOOLS };
    },
    async deleteSession(id) {
      await latency();
      const mock = session(id);
      if (mock.detail.status === "recording") fail("session_recording", "Finish the session before deleting it.", 409);
      store.sessions.delete(id);
      return { sessionId: id, deleted: true };
    },
    async deleteAllSessions() {
      await wait(500);
      const deletedSessions = store.sessions.size;
      for (const terminal of terminals.values()) terminal.kill();
      terminals.clear();
      store.sessions.clear();
      return { deletedSessions };
    },
    async getFileTree(id) {
      await latency();
      return { root: buildTree(Object.keys(session(id).files)) };
    },
    async readFile(id, path) {
      await latency();
      const content = session(id).files[path];
      if (content === undefined) fail("file_not_found", `No file ${path} in the workspace.`, 404);
      return { path, content: content ?? "", size: (content ?? "").length, binary: false };
    },
    async writeFile(id, { path, content }) {
      await latency();
      const mock = recording(id);
      const before = mock.files[path] ?? null;
      if (before === content) return { path, created: false, additions: 0, deletions: 0, seq: null };
      mock.files[path] = content;
      const { diff, additions, deletions } = diffTexts(path, before, content);
      mock.changedBy.set(path, [...(mock.changedBy.get(path) ?? []), "human"]);
      const event = store.append(id, "file.edit", "user", null, { itemId: null, path, additions, deletions, diff, actor: "human" });
      mock.lastChanged.set(path, event.ts);
      return { path, created: before === null, additions, deletions, seq: event.seq };
    },
    async getChanges(id) {
      await latency();
      return { files: changesOf(session(id)) };
    },
    async runTests(id) {
      await wait(1500);
      return runTests(id);
    },
    async listTerminals(id) {
      await latency();
      return { terminals: [...terminals.values()].filter((terminal) => terminal.info.sessionId === id).map((terminal) => terminal.info) };
    },
    async createTerminal(id, request) {
      await wait(300);
      recording(id);
      const tool = TOOLS.find((candidate) => candidate.kind === request.kind);
      if (!tool?.installed) fail("tool_not_installed", `${tool?.label ?? request.kind} is not installed or not on PATH.`);
      const count = [...terminals.values()].filter((terminal) => terminal.info.sessionId === id && terminal.info.kind === request.kind).length + 1;
      const terminal = new MockTerminal(store, id, request.kind, crypto.randomUUID(), count);
      terminals.set(terminal.info.id, terminal);
      store.append(id, "tool.call", "user", request.kind === "shell" ? null : request.kind, { itemId: null, tool: `launch:${request.kind}`, kind: "other", input: {}, terminalId: terminal.info.id });
      return terminal.info;
    },
    async killTerminal(_id, terminalId) {
      await latency();
      const terminal = terminals.get(terminalId) ?? fail("terminal_not_found", `No terminal ${terminalId}.`, 404);
      terminal.kill();
      terminals.delete(terminalId);
      return terminal.info;
    },
    eventSocket,
    terminalSocket,
    getRoom: () => roomCall(async () => room.view()),
    joinRoom: (request) => roomCall(() => room.join(request)),
    consentRoom: (hash) => roomCall(() => room.consent(hash)),
    declineRoom: () => roomCall(() => room.decline()),
    pauseRoom: () => roomCall(() => room.pause()),
    resumeRoom: () => roomCall(() => room.resume()),
    leaveRoom: () => roomCall(() => room.leave()),
    dismissRoom: () => roomCall(() => room.dismiss()),
    roomSocket,
    mockRoom: room,
  };
}
