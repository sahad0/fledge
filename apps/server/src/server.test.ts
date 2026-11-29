import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { FledgeEvent, Report, SessionDetail } from "@fledge/core";
import { findChainBreak } from "@fledge/core/node";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  NODE_TEST_FAIL,
  NODE_TEST_PASS,
  permissionRequest,
  postBash,
  postEdit,
  postShellFailure,
  preToolUse,
  stop,
  userPromptSubmit,
} from "./test/claudeFixtures.ts";
import { demoWorkspace, gitCommitAll, openSocket, startTestServer, type TestServer } from "./test/helpers.ts";

const FIXED_CART = `// All amounts are integer cents.

const DISCOUNTS = {
  SAVE10: (amount) => amount * 0.9,
  FLAT500: (amount) => Math.max(0, amount - 500),
};

/** Sum of price x quantity over the cart's items. */
export function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

/**
 * The amount to charge: subtotal, minus the discount code if any, plus tax, rounded to a cent.
 * @param {{ price: number, quantity: number }[]} items
 * @param {{ discountCode?: string, taxRate?: number }} [options]
 */
export function total(items, options = {}) {
  const { taxRate = 0, discountCode } = options;
  let base = subtotal(items);
  if (discountCode !== undefined) {
    const apply = DISCOUNTS[discountCode.toUpperCase()];
    if (apply === undefined) throw new Error(\`Unknown discount code: \${discountCode}\`);
    base = apply(base);
  }
  return Math.round(base + base * taxRate);
}
`;

const EXTRA_TEST = `import assert from "node:assert/strict";
import { test } from "node:test";

import { total } from "../src/cart.js";

test("an empty cart costs nothing", () => {
  assert.equal(total([], { discountCode: "SAVE10" }), 0);
});
`;

describe("Fledge server, end to end", () => {
  let t: TestServer;
  let workspace: string;
  let session: SessionDetail;
  let hookUrl: string;

  const hook = async (payload: unknown) => {
    const response = await fetch(hookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(response.status).toBe(204);
  };
  const events = async (): Promise<FledgeEvent[]> =>
    (await t.api("GET", `/api/sessions/${session.id}/events?limit=2000`)).json.events;

  beforeAll(async () => {
    t = await startTestServer();
    workspace = await demoWorkspace(t.dir);
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("guards every route with the right token, Host and Origin", async () => {
    expect((await t.api("GET", "/api/health", undefined, null)).status).toBe(200);
    expect((await t.api("GET", "/api/sessions", undefined, null)).json.error.code).toBe("unauthorized");
    expect((await t.api("GET", "/api/sessions", undefined, t.server.mcpToken)).status).toBe(401);
    const evil = await fetch(`${t.server.origin}/api/sessions`, {
      headers: { authorization: `Bearer ${t.server.uiToken}`, origin: "http://evil.example" },
    });
    expect(evil.status).toBe(403);
    const mcpWithUiToken = await fetch(`${t.server.origin}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${t.server.uiToken}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(mcpWithUiToken.status).toBe(401);
    expect((await fetch(`${t.server.origin}/hooks/claude/not-a-token`, { method: "POST", body: "{}" })).status).toBe(404);
  });

  it("refuses a workspace that is not a git repository", async () => {
    const { status, json } = await t.api("POST", "/api/sessions", { workspaceRoot: t.dir });
    expect(status).toBe(400);
    expect(json.error.code).toBe("not_a_git_repo");
  });

  it("creates a session with the task snapshotted and HEAD recorded", async () => {
    const { status, json } = await t.api("POST", "/api/sessions", { workspaceRoot: workspace, provider: "claude" });
    expect(status).toBe(201);
    session = json;
    expect(session.status).toBe("recording");
    expect(session.task?.testCommand).toBe("npm test");
    expect(session.task?.checklist.length).toBe(5);
    expect(session.startHeadSha).toMatch(/^[0-9a-f]{40}$/);
    expect(session.branch).toBe("main");
    for (const key of ["summary", "kind", "difficulty", "stack"]) expect(session.task).toHaveProperty(key);
    hookUrl = `${t.server.origin}/hooks/claude/${t.server.service.store.hookToken(session.id)}`;

    // Editing the task file later does not change the session's task.
    writeFileSync(join(workspace, "fledge.task.json"), JSON.stringify({ id: "x", title: "x", instructions: "x", testCommand: "exit 0" }));
    const { json: task } = await t.api("GET", `/api/sessions/${session.id}/task`);
    expect(task.task.testCommand).toBe("npm test");
    const [start] = await events();
    expect(start?.type).toBe("session.start");
    expect(start?.data).toMatchObject({ headSha: session.startHeadSha, task: { id: "cart-totals" } });
  });

  it("records Claude Code hooks as events, idempotently", async () => {
    const live = await openSocket(
      `${t.server.origin.replace("http", "ws")}/ws/sessions/${session.id}/events?afterSeq=-1`,
      t.server.uiToken,
    );
    await live.waitFor((message) => message.type === "ready");

    const cartPath = join(workspace, "src", "cart.js");
    const before = readFileSync(cartPath, "utf8");
    await hook(userPromptSubmit(workspace, "Make total() in src/cart.js apply SAVE10 and FLAT500 before tax, case-insensitive, and throw on unknown codes. Run npm test after."));
    await hook(preToolUse(workspace, "Bash", { command: "npm test" }, "toolu_bash_1"));
    await hook(postShellFailure(workspace, "PowerShell", "npm test", 1, NODE_TEST_FAIL, "toolu_bash_1"));
    await hook(preToolUse(workspace, "Edit", { file_path: cartPath, old_string: "x", new_string: "y" }, "toolu_edit_1"));
    await hook(permissionRequest(workspace, "Edit", { file_path: cartPath, old_string: "x", new_string: "y" }));
    // Claude Code edits the file, then reports it.
    writeFileSync(cartPath, FIXED_CART);
    const postEditPayload = postEdit(workspace, cartPath, before, FIXED_CART, "x", "y", "toolu_edit_1");
    await hook(postEditPayload);
    await hook(postEditPayload); // a replay records nothing
    await hook(preToolUse(workspace, "Bash", { command: "npm test" }, "toolu_bash_2"));
    await hook(postBash(workspace, "npm test", NODE_TEST_PASS, "toolu_bash_2"));
    await hook(stop(workspace, "total() now applies SAVE10 and FLAT500 before tax; all 6 tests pass."));

    const log = await events();
    // The task file was edited on disk after the start, by nobody on record. Fledge notices such a
    // hand edit within seconds, so where it lands among the hooks depends on timing: check it apart.
    const isTaskEdit = (event: FledgeEvent) => event.type === "file.edit" && event.data.path === "fledge.task.json";
    expect(log.filter(isTaskEdit).map((event) => event.data.actor)).toEqual(["human"]);
    const types = log.filter((event) => !isTaskEdit(event)).map((event) => event.type);
    expect(types).toEqual([
      "session.start",
      "prompt.submitted",
      "tool.call",
      "tool.result",
      "command.run",
      "test.run",
      "tool.call",
      "tool.call",
      "tool.result",
      "file.edit",
      "tool.call",
      "tool.result",
      "command.run",
      "test.run",
      "agent.response",
    ]);
    const byType = (type: string) => log.filter((event) => event.type === type);
    expect(byType("prompt.submitted")[0]?.source).toBe("user");
    expect(byType("tool.call")[1]?.data).toMatchObject({ tool: "Edit", kind: "other", itemId: "toolu_edit_1" });
    expect(byType("tool.call")[2]?.data).toMatchObject({ tool: "Edit", kind: "approval" });
    expect(byType("tool.result")[1]?.data).toMatchObject({ status: "completed", approval: { decision: "allow" } });
    const edit = byType("file.edit").find((event) => event.data.path === "src/cart.js")!;
    expect(edit.data).toMatchObject({ path: "src/cart.js", actor: "agent", itemId: "toolu_edit_1" });
    expect(edit.data.additions).toBeGreaterThan(5);
    expect(String(edit.data.diff)).toContain("+const DISCOUNTS = {");
    expect(byType("command.run")[0]?.data).toMatchObject({ exitCode: 1, failed: true });
    expect(byType("test.run")[0]?.data).toMatchObject({ ok: false, passed: 2, failed: 4, runner: "node", origin: "agent" });
    expect(byType("test.run")[1]?.data).toMatchObject({ ok: true, passed: 6, failed: 0, origin: "agent" });
    expect(byType("agent.response")[0]?.data).toMatchObject({ phase: "final" });
    // The agent's own edit was accounted for, so ground truth did not log it again as a human one.
    expect(byType("file.edit").map((event) => [event.data.path, event.data.actor]).sort()).toEqual([
      ["fledge.task.json", "human"],
      ["src/cart.js", "agent"],
    ]);

    await live.waitFor((message) => message.type === "event" && message.event.type === "agent.response");
    expect(live.messages.filter((message) => message.type === "event")).toHaveLength(log.length);
    live.close();
  });

  it("serves the file tree and file contents, and rejects paths outside the workspace", async () => {
    const { json: tree } = await t.api("GET", `/api/sessions/${session.id}/files/tree`);
    const names = (node: any): string[] => [node.path, ...(node.children ?? []).flatMap(names)];
    expect(names(tree.root)).toEqual(expect.arrayContaining(["src", "src/cart.js", "test/cart.test.js", "fledge.task.json"]));
    expect(names(tree.root).some((path) => path.startsWith(".git"))).toBe(false);

    const { json: file } = await t.api("GET", `/api/sessions/${session.id}/files/content?path=src/cart.js`);
    expect(file).toMatchObject({ path: "src/cart.js", binary: false });
    expect(file.content).toContain("DISCOUNTS");

    for (const path of ["../outside.txt", "..\\outside.txt", ".git/config", "C:/Windows/win.ini", "/etc/passwd"]) {
      const read = await t.api("GET", `/api/sessions/${session.id}/files/content?path=${encodeURIComponent(path)}`);
      expect(read.json.error.code, path).toBe("path_outside_workspace");
      const write = await t.api("PUT", `/api/sessions/${session.id}/files/content`, { path, content: "x" });
      expect(write.json.error.code, path).toBe("path_outside_workspace");
    }
  });

  it("records a write through the Files API as a human edit", async () => {
    const { status, json } = await t.api("PUT", `/api/sessions/${session.id}/files/content`, {
      path: "test/extra.test.js",
      content: EXTRA_TEST,
    });
    expect(status).toBe(200);
    expect(json).toMatchObject({ path: "test/extra.test.js", created: true, additions: 8, deletions: 0 });
    const event = (await events()).find((entry) => entry.seq === json.seq)!;
    expect(event.data).toMatchObject({ actor: "human", path: "test/extra.test.js", additions: 8 });
  });

  it("runs the snapshotted test command and records the result", async () => {
    const { status, json } = await t.api("POST", `/api/sessions/${session.id}/tests`);
    expect(status).toBe(200);
    expect(json).toMatchObject({ ok: true, exitCode: 0, timedOut: false, command: "npm test", runner: "node", passed: 7, failed: 0 });
    const event = (await events()).find((entry) => entry.seq === json.seq)!;
    expect(event).toMatchObject({ type: "test.run", source: "user", data: { origin: "app", ok: true } });
  });

  it("lists changes since the session start with who made them", async () => {
    const { json } = await t.api("GET", `/api/sessions/${session.id}/changes`);
    const byPath = Object.fromEntries(json.files.map((file: any) => [file.path, file]));
    expect(byPath["src/cart.js"]).toMatchObject({ status: "modified", changedBy: ["agent"], lastChangedBy: "agent" });
    expect(byPath["test/extra.test.js"]).toMatchObject({ status: "added", changedBy: ["human"], additions: 8 });
    expect(byPath["fledge.task.json"]).toMatchObject({ status: "modified", changedBy: ["human"] });
  });

  it("serves MCP tools to a client holding the MCP token", async () => {
    const client = new Client({ name: "fledge-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${t.server.origin}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${t.server.mcpToken}` } },
      }),
    );
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
      "fledge_get_report",
      "fledge_get_session_events",
      "fledge_get_task",
      "fledge_list_sessions",
      "fledge_run_tests",
    ]);
    const listed = await client.callTool({ name: "fledge_list_sessions", arguments: {} });
    expect((listed.structuredContent as any).sessions[0].id).toBe(session.id);
    const page = await client.callTool({ name: "fledge_get_session_events", arguments: { sessionId: session.id, limit: 3 } });
    expect((page.structuredContent as any).events).toHaveLength(3);
    expect((page.structuredContent as any).nextAfterSeq).toBe(2);
    const task = await client.callTool({ name: "fledge_get_task", arguments: { sessionId: session.id } });
    expect((task.structuredContent as any).task.id).toBe("cart-totals");
    const missing = await client.callTool({ name: "fledge_get_report", arguments: { sessionId: "nope" } });
    expect(missing.isError).toBe(true);
    await client.close();
  });

  it("logs human changes and commits from git at session end, then reports and verifies", async () => {
    appendFileSync(join(workspace, "README.md"), "\nNotes from the candidate.\n");
    gitCommitAll(workspace, "Apply discount codes");

    const { status, json: ended } = await t.api("POST", `/api/sessions/${session.id}/end`);
    expect(status).toBe(200);
    expect(ended.status).toBe("ended");

    const log = await events();
    const tail = log.slice(-3).map((event) => [event.type, event.data.actor ?? event.data.origin ?? null, event.data.path ?? null]);
    expect(tail).toEqual([
      ["file.edit", "human", "README.md"],
      ["git.commit", "detected", null],
      ["session.end", null, null],
    ]);
    const humanPaths = log.filter((event) => event.type === "file.edit" && event.data.actor === "human").map((event) => event.data.path);
    expect(humanPaths.sort()).toEqual(["README.md", "fledge.task.json", "test/extra.test.js"]);
    const commit = log.find((event) => event.type === "git.commit")!;
    expect(commit.data).toMatchObject({ origin: "detected", message: "Apply discount codes", filesChanged: 4 });
    expect(log.at(-1)?.type).toBe("session.end");

    // Closed means closed: no more events, from hooks or the API.
    await hook(userPromptSubmit(workspace, "one more thing", "prompt-2"));
    expect((await events()).length).toBe(log.length);
    expect((await t.api("POST", `/api/sessions/${session.id}/tests`)).json.error.code).toBe("session_ended");

    const { json: verify } = await t.api("GET", `/api/sessions/${session.id}/verify`);
    expect(verify).toMatchObject({ ok: true, checked: log.length, firstBrokenSeq: null });
    expect(findChainBreak(log)).toBeNull();

    const { json: report } = (await t.api("GET", `/api/sessions/${session.id}/report`)) as { json: Report };
    expect(report.chain.firstBrokenSeq).toBeNull();
    expect(report.selfRecorded).toBe(true);
    // One prompt over a few seconds is too thin to score, but skills are still measured.
    expect(report.scoringVersion).toBe("0.3.0");
    expect(report.overallScore).toBeNull();
    expect(report.band).toBeNull();
    expect(report.evidence.sufficient).toBe(false);
    expect(report.evidence.reasons).toHaveLength(2);
    expect(report.evidence.reasons[0]).toMatch(/^Only 1 prompt recorded/);
    expect(report.notes).toEqual([]);
    const skill = (key: string) => report.skills.find((entry) => entry.key === key)!.score;
    expect(skill("verification")).toBe(100);
    // The only failure came before any agent edit, so there was no agent error to recover from.
    expect(skill("debugging_recovery")).toBeNull();
    expect(skill("outcome")).toBe(100);
    const metric = (key: string) => report.metrics.find((entry) => entry.key === key)!.value;
    expect(metric("human_edits")).toBe(3);
    expect(metric("committed")).toBe(1);
  });

  it("keeps the events table append-only at the database level", () => {
    const db = new DatabaseSync(join(t.dir, "home", "fledge.sqlite"));
    try {
      expect(() => db.exec("UPDATE events SET ts = 'x'")).toThrow(/append-only/);
      expect(() => db.exec("DELETE FROM events")).toThrow(/append-only/);
    } finally {
      db.close();
    }
  });
});
