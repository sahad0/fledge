import {
  diffTexts,
  scoreSession,
  type ApiErrorCode,
  type ChangeActor,
  type FileChange,
  type FileTreeNode,
  type SessionDetail,
  type TerminalServerMessage,
  type ToolInfo,
} from "@fledge/core";

import type { FledgeClient } from "../api/client.ts";
import { ApiError } from "../api/errors.ts";
import type { SocketOpener } from "../api/socket.ts";
import { LogBuilder } from "./logBuilder.ts";
import { MockTerminal } from "./mockTerminal.ts";
import { ORDERS_FILES } from "./sampleFiles.ts";
import { REFUND_CLAUDE_SCREEN } from "./refundScenario.ts";
import { MockStore, REFUND_SESSION_ID, type MockSession } from "./store.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const latency = () => wait(120 + Math.random() * 230);

const fail = (code: ApiErrorCode, message: string, status = 400): never => {
  throw new ApiError(code, message, status);
};

const TOOLS: ReadonlyArray<ToolInfo> = [
  { kind: "claude", label: "Claude Code", installed: true, version: "2.4.1 (Claude Code)", recorded: true },
  { kind: "codex", label: "Codex", installed: true, version: "0.98.0", recorded: false },
  { kind: "gemini", label: "Gemini CLI", installed: false, version: null, recorded: false },
  { kind: "shell", label: "Plain shell", installed: true, version: null, recorded: false },
];

const ORDERS_TASK = {
  id: "orders-pagination",
  title: "Paginate the orders list",
  instructions: "The admin dashboard loads every order at once. Add cursor pagination to listOrders and the handler, with tests.",
  checklist: ["Return a next cursor", "Keep the default page size at 50", "Tests cover the last page"],
  testCommand: "node --test",
  timeLimitMinutes: 45,
};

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
  const lower = path.toLowerCase();
  if (lower.includes("missing")) fail("workspace_not_found", `${path} is not a folder.`);
  if (lower.includes("not-git")) fail("not_a_git_repo", `${path} is not inside a git repository.`);
  if (lower.includes("bad-task")) fail("invalid_task", "fledge.task.json does not match the task format.");
}

/** The FledgeClient interface over in-memory sample data. Only bundled in mock mode. */
export function createMockClient(): FledgeClient {
  const store = new MockStore();
  const terminals = new Map<string, MockTerminal>();
  const seeded = [
    new MockTerminal(store, REFUND_SESSION_ID, "claude", "3f1e7c2a-claude", 1, { screen: REFUND_CLAUDE_SCREEN, awaiting: "Bash" }),
    new MockTerminal(store, REFUND_SESSION_ID, "codex", "8a4d0b6e-codex", 1),
  ];
  for (const terminal of seeded) terminals.set(terminal.info.id, terminal);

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
      const task = request.workspaceRoot.toLowerCase().includes("no-task") ? null : ORDERS_TASK;
      const id = crypto.randomUUID();
      const log = new LogBuilder(id, Date.now());
      const title = request.title ?? task?.title ?? request.workspaceRoot.split(/[\\/]/).at(-1) ?? "Session";
      log.push("session.start", "system", null, { title, workspaceRoot: request.workspaceRoot, provider: request.provider ?? null, model: null, task, headSha: "f00d123" });
      const detail: SessionDetail = {
        id,
        title,
        workspaceRoot: request.workspaceRoot,
        provider: request.provider ?? null,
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
      };
      store.sessions.set(id, { detail, log, before: { ...ORDERS_FILES }, files: { ...ORDERS_FILES }, changedBy: new Map(), lastChanged: new Map() });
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
      const scored = scoreSession(mock.detail, mock.log.events);
      return { ...scored, chain: { checked: mock.log.events.length, firstBrokenSeq: null }, generatedAt: new Date().toISOString() };
    },
    async getTools() {
      await latency();
      return { tools: TOOLS };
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
      store.append(id, "tool.call", "user", null, { itemId: null, tool: `launch:${request.kind}`, kind: "other", input: {} });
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
  };
}
