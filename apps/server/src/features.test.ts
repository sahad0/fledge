import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { scoreSession, type InspectBundleResponse, type ReportBundle, type SessionDetail } from "@fledge/core";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startServer } from "./app.ts";
import { configFromEnv } from "./config.ts";
import { postEdit, preToolUse, stop, userPromptSubmit } from "./test/claudeFixtures.ts";
import { demoWorkspace, startTestServer, type TestServer } from "./test/helpers.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

describe("workspace inspection", () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("previews a folder with the codes session creation would answer", async () => {
    const missing = await t.api("POST", "/api/workspaces/inspect", { path: join(t.dir, "nope") });
    expect(missing.status).toBe(200);
    expect(missing.json).toMatchObject({ exists: false, isGitRepo: false, branch: null, task: null });
    expect(missing.json.problem.code).toBe("workspace_not_found");

    const plain = join(t.dir, "plain");
    mkdirSync(plain);
    writeFileSync(join(plain, "fledge.task.json"), JSON.stringify({ id: "p", title: "Plain", instructions: "x", kind: "debug" }));
    const notGit = (await t.api("POST", "/api/workspaces/inspect", { path: plain })).json;
    expect(notGit).toMatchObject({ exists: true, isGitRepo: false, problem: { code: "not_a_git_repo" } });
    expect(notGit.task).toMatchObject({ id: "p", kind: "debug", difficulty: null });
    expect((await t.api("POST", "/api/sessions", { workspaceRoot: plain })).json.error.code).toBe("not_a_git_repo");

    const workspace = await demoWorkspace(t.dir);
    const good = (await t.api("POST", "/api/workspaces/inspect", { path: workspace })).json;
    expect(good).toMatchObject({ path: resolve(workspace), exists: true, isGitRepo: true, branch: "main", problem: null });
    expect(good.task.id).toBe("cart-totals");

    writeFileSync(join(workspace, "fledge.task.json"), JSON.stringify({ id: "x", title: "x", instructions: "x", kind: "chore" }));
    const invalid = (await t.api("POST", "/api/workspaces/inspect", { path: workspace })).json;
    expect(invalid).toMatchObject({ isGitRepo: true, task: null, problem: { code: "invalid_task" } });
    expect(invalid.problem.details.length).toBeGreaterThan(0);
    expect((await t.api("POST", "/api/sessions", { workspaceRoot: workspace })).json.error.code).toBe("invalid_task");

    expect((await t.api("POST", "/api/workspaces/inspect", {})).json.error.code).toBe("bad_request");
  });
});

describe("practice task library", () => {
  let t: TestServer;
  let tasksDir: string;
  beforeAll(async () => {
    tasksDir = mkdtempSync(join(tmpdir(), "fledge-tasks-"));
    const task = (folder: string, content: string | null, files: Record<string, string> = {}) => {
      mkdirSync(join(tasksDir, folder, "src"), { recursive: true });
      if (content !== null) writeFileSync(join(tasksDir, folder, "fledge.task.json"), content);
      for (const [name, text] of Object.entries(files)) writeFileSync(join(tasksDir, folder, name), text);
    };
    const valid = {
      id: "fix-rounding",
      title: "Fix rounding",
      instructions: "Round to the cent.",
      summary: "A rounding bug in the invoice total.",
      kind: "bugfix",
      difficulty: "easy",
      stack: "Node.js",
      testCommand: "npm test",
    };
    task("a-valid", JSON.stringify(valid), { "src/index.js": "export const x = 1;\n" });
    task("b-half-written", "{ \"id\": \"half\", ");
    task("c-no-task-file", null);
    task("d-duplicate", JSON.stringify({ ...valid, title: "Copy" }));
    task("e-bad-kind", JSON.stringify({ ...valid, id: "bad-kind", kind: "chore" }));
    mkdirSync(join(tasksDir, "a-valid", "node_modules", "dep"), { recursive: true });
    writeFileSync(join(tasksDir, "a-valid", "node_modules", "dep", "index.js"), "");
    t = await startTestServer({ tasksDir });
  });
  afterAll(async () => {
    await t?.cleanup();
    rmSync(tasksDir, { recursive: true, force: true });
  });

  it("lists valid tasks and explains the folders it skipped", async () => {
    const { status, json } = await t.api("GET", "/api/tasks/library");
    expect(status).toBe(200);
    expect(json.tasks).toEqual([
      {
        id: "fix-rounding",
        folder: "a-valid",
        task: expect.objectContaining({ summary: "A rounding bug in the invoice total.", kind: "bugfix", difficulty: "easy", stack: "Node.js" }),
      },
    ]);
    expect(json.skipped.map((entry: any) => entry.folder)).toEqual(["b-half-written", "c-no-task-file", "d-duplicate", "e-bad-kind"]);
    expect(json.skipped.find((entry: any) => entry.folder === "e-bad-kind").reason).toMatch(/kind/);
  });

  it("copies a task into a fresh git repository under the practice folder", async () => {
    const { status, json } = await t.api("POST", "/api/tasks/library/fix-rounding/workspaces");
    expect(status).toBe(201);
    expect(json.taskId).toBe("fix-rounding");
    const practice = join(t.dir, "practice");
    const rel = relative(practice, json.workspaceRoot);
    expect(rel).toMatch(/^fix-rounding-\d{8}-\d{6}$/);
    expect(readFileSync(join(json.workspaceRoot, "src", "index.js"), "utf8")).toContain("export const x");
    expect(git(json.workspaceRoot, "rev-list", "--count", "HEAD")).toBe("1");
    expect(git(json.workspaceRoot, "status", "--porcelain")).toBe("");
    expect(git(json.workspaceRoot, "ls-files")).not.toContain("node_modules");

    // A second copy in the same second gets its own folder, and a session can start there.
    const second = (await t.api("POST", "/api/tasks/library/fix-rounding/workspaces")).json;
    expect(second.workspaceRoot).not.toBe(json.workspaceRoot);
    const session = await t.api("POST", "/api/sessions", { workspaceRoot: second.workspaceRoot });
    expect(session.status).toBe(201);
    expect(session.json.task).toMatchObject({ id: "fix-rounding", kind: "bugfix" });

    const unknown = await t.api("POST", "/api/tasks/library/half/workspaces");
    expect(unknown).toMatchObject({ status: 404, json: { error: { code: "task_not_found" } } });
    const escape = await t.api("POST", `/api/tasks/library/${encodeURIComponent("../a-valid")}/workspaces`);
    expect(escape.json.error.code).toBe("task_not_found");
  });

  it("lists the bundled example tasks by default", async () => {
    const bundled = await startTestServer();
    try {
      const { json } = await bundled.api("GET", "/api/tasks/library");
      expect(json.tasks.map((entry: any) => entry.id)).toContain("cart-totals");
    } finally {
      await bundled.cleanup();
    }
  });
});

describe("candidate notes and report bundles", () => {
  let t: TestServer;
  let session: SessionDetail;
  let bundle: ReportBundle;

  beforeAll(async () => {
    t = await startTestServer();
    const workspace = await demoWorkspace(t.dir);
    session = (await t.api("POST", "/api/sessions", { workspaceRoot: workspace })).json;
    const hookUrl = `${t.server.origin}/hooks/claude/${t.server.service.store.hookToken(session.id)}`;
    const hook = (payload: unknown) =>
      fetch(hookUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const cart = join(workspace, "src", "cart.js");
    const before = readFileSync(cart, "utf8");
    const after = before.replace("export function total", "// Discounts come next.\nexport function total");
    await hook(userPromptSubmit(workspace, "Add discount codes to total() in src/cart.js."));
    await hook(preToolUse(workspace, "Edit", { file_path: cart }, "toolu_1"));
    writeFileSync(cart, after);
    await hook(postEdit(workspace, cart, before, after, "a", "b", "toolu_1"));
    await hook(stop(workspace, "Done."));
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("adds, lists, edits and deletes notes, during and after the session", async () => {
    const path = `/api/sessions/${session.id}/notes`;
    const first = await t.api("POST", path, { text: "  I asked for a plan first.  " });
    expect(first.status).toBe(201);
    expect(first.json).toMatchObject({ sessionId: session.id, seq: null, text: "I asked for a plan first." });
    expect(first.json.createdAt).toBe(first.json.updatedAt);

    const second = await t.api("POST", path, { text: "This edit was deliberate.", seq: 2 });
    expect(second.json.seq).toBe(2);
    expect((await t.api("POST", path, { text: "x", seq: 999 })).json.error.code).toBe("bad_request");
    expect((await t.api("POST", path, { text: "x".repeat(2001) })).json.error.code).toBe("bad_request");
    expect((await t.api("POST", path, { text: "   " })).json.error.code).toBe("bad_request");
    expect((await t.api("POST", path, { text: "x".repeat(2000) })).status).toBe(201);

    await t.api("POST", `/api/sessions/${session.id}/end`);
    const edited = await t.api("PATCH", `${path}/${second.json.id}`, { text: "Deliberate: keeps the API.", seq: null });
    expect(edited.status).toBe(200);
    expect(edited.json).toMatchObject({ text: "Deliberate: keeps the API.", seq: null, createdAt: second.json.createdAt });
    expect(edited.json.updatedAt >= second.json.updatedAt).toBe(true);

    const deleted = await t.api("DELETE", `${path}/${first.json.id}`);
    expect(deleted.json.id).toBe(first.json.id);
    expect((await t.api("DELETE", `${path}/${first.json.id}`)).json.error.code).toBe("note_not_found");
    expect((await t.api("PATCH", `${path}/nope`, { text: "y" })).status).toBe(404);
    expect((await t.api("GET", "/api/sessions/nope/notes")).json.error.code).toBe("session_not_found");

    const { json: list } = await t.api("GET", path);
    expect(list.notes.map((note: any) => note.text)).toEqual(["Deliberate: keeps the API.", "x".repeat(2000)]);
    const { json: report } = await t.api("GET", `/api/sessions/${session.id}/report`);
    expect(report.notes).toEqual(list.notes);

    // Notes are not events: the chain is untouched.
    expect((await t.api("GET", `/api/sessions/${session.id}/verify`)).json.ok).toBe(true);
  });

  it("exports a bundle that a fresh copy of Fledge verifies", async () => {
    const response = await fetch(`${t.server.origin}/api/sessions/${session.id}/bundle`, {
      headers: { authorization: `Bearer ${t.server.uiToken}` },
    });
    expect(response.headers.get("content-disposition")).toMatch(/^attachment; filename="fledge-cart-totals-\d{4}-\d{2}-\d{2}\.fledge\.json"$/);
    bundle = (await response.json()) as ReportBundle;
    expect(bundle).toMatchObject({ format: "fledge.bundle", formatVersion: 1, session: { id: session.id, branch: "main" } });
    expect(bundle.events.length).toBe(bundle.session.eventCount);
    expect(bundle.headHash).toBe(bundle.events.at(-1)!.hash);
    expect(bundle.notes).toHaveLength(2);
    expect(bundle.report.notes).toEqual(bundle.notes);

    const other = await startTestServer();
    try {
      const { status, json } = (await other.api("POST", "/api/bundles/inspect", bundle)) as { status: number; json: InspectBundleResponse };
      expect(status).toBe(200);
      expect(json.verified).toEqual({ chainOk: true, firstBrokenSeq: null, checked: bundle.events.length, reportMatches: true });
      expect(json.report.chain).toEqual({ checked: bundle.events.length, firstBrokenSeq: null, reason: null });
      expect(json.report.overallScore).toBe(bundle.report.overallScore);
      expect(json.notes).toEqual(bundle.notes);
      expect(json.bundledScoringVersion).toBe("0.3.0");
      // Nothing was stored.
      expect((await other.api("GET", "/api/sessions")).json.sessions).toEqual([]);
    } finally {
      await other.cleanup();
    }
  });

  it("flags edited events, a moved head and a doctored report", async () => {
    const inspect = async (changed: unknown) => (await t.api("POST", "/api/bundles/inspect", changed)).json.verified;
    const copy = (): any => structuredClone(bundle);

    const edited = copy();
    edited.events[2].data.text = "A much better prompt, written afterwards.";
    const editedResult = (await t.api("POST", "/api/bundles/inspect", edited)).json as InspectBundleResponse;
    // The change does not touch anything scored, so the bundled numbers still follow from the events.
    expect(editedResult.verified).toMatchObject({ chainOk: false, firstBrokenSeq: 2, reportMatches: true });
    // But a broken log gets no score anywhere in the returned report.
    expect(bundle.report.skills.some((skill) => skill.score !== null)).toBe(true);
    expect(editedResult.report).toMatchObject({ overallScore: null, band: null });
    expect(editedResult.report.skills.every((skill) => skill.score === null)).toBe(true);
    expect(editedResult.report.chain).toEqual({
      checked: bundle.events.length,
      firstBrokenSeq: 2,
      reason: "Event 2 was changed, removed or reordered after it was recorded, so the log cannot be trusted and this report gives no score.",
    });

    // A prompt rewritten to look better, with the report left as exported: the numbers no longer follow.
    const rewritten = copy();
    const prompt = rewritten.events.find((event: any) => event.type === "prompt.submitted");
    prompt.data.text = "Read src/cart.js and its tests first, plan the change, write a failing test for SAVE10, then fix total() without changing its API and run npm test.";
    prompt.data.chars = prompt.data.text.length;
    expect(await inspect(rewritten)).toMatchObject({ chainOk: false, firstBrokenSeq: prompt.seq, reportMatches: false });
    // The report rewritten to match too: consistent, but the chain still gives it away.
    const rescored = scoreSession(rewritten.session, rewritten.events);
    Object.assign(rewritten.report, { skills: rescored.skills, metrics: rescored.metrics, keyMoments: rescored.keyMoments, toolUse: rescored.toolUse, evidence: rescored.evidence, overallScore: rescored.overallScore, band: rescored.band });
    expect(await inspect(rewritten)).toMatchObject({ chainOk: false, firstBrokenSeq: prompt.seq, reportMatches: true });

    const dropped = copy();
    dropped.events.splice(1, 1);
    expect(await inspect(dropped)).toMatchObject({ chainOk: false, firstBrokenSeq: 2 });

    const truncated = copy();
    truncated.events.pop();
    const last = truncated.events.at(-1).seq;
    expect(await inspect(truncated)).toMatchObject({ chainOk: false, firstBrokenSeq: last });

    const doctored = copy();
    doctored.report.overallScore = 97;
    doctored.report.band = "strong";
    expect(await inspect(doctored)).toMatchObject({ chainOk: true, reportMatches: false });
  });

  it("gives no score for a stored session whose log was altered in the database", async () => {
    const db = new DatabaseSync(join(t.dir, "home", "fledge.sqlite"));
    try {
      // Only a test, or someone with the file, can do this: the trigger forbids it otherwise.
      db.exec("DROP TRIGGER events_reject_update");
      db.prepare("UPDATE events SET data = json_set(data, '$.text', 'edited later') WHERE session = ? AND type = 'prompt.submitted'").run(session.id);
    } finally {
      db.close();
    }
    const seq = bundle.events.find((event) => event.type === "prompt.submitted")!.seq;
    const { json: report } = await t.api("GET", `/api/sessions/${session.id}/report`);
    expect(report).toMatchObject({ overallScore: null, band: null, chain: { firstBrokenSeq: seq, reason: expect.stringContaining(`Event ${seq} `) } });
    expect(report.skills.every((skill: any) => skill.score === null)).toBe(true);
    const exported = (await t.api("GET", `/api/sessions/${session.id}/bundle`)).json as ReportBundle;
    expect(exported.report).toMatchObject({ overallScore: null, chain: { firstBrokenSeq: seq } });
    // The exporter already withheld the scores, so the bundled report still matches its events.
    expect((await t.api("POST", "/api/bundles/inspect", exported)).json.verified).toMatchObject({
      chainOk: false,
      firstBrokenSeq: seq,
      reportMatches: true,
    });
  });

  it("rejects what is not a bundle, and bundles over 20 MB", async () => {
    const notBundle = await t.api("POST", "/api/bundles/inspect", { hello: "world" });
    expect(notBundle).toMatchObject({ status: 400, json: { error: { code: "invalid_bundle" } } });
    const notJson = await fetch(`${t.server.origin}/api/bundles/inspect`, {
      method: "POST",
      headers: { authorization: `Bearer ${t.server.uiToken}`, "content-type": "application/json" },
      body: "this is not json",
    });
    expect(((await notJson.json()) as any).error.code).toBe("invalid_bundle");

    const huge = { ...bundle, padding: "x".repeat(21 * 1024 * 1024) };
    const tooLarge = await t.api("POST", "/api/bundles/inspect", huge);
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.json.error).toMatchObject({ code: "payload_too_large", message: expect.stringMatching(/20 MB/) });

    // Up to 20 MB is accepted (the 8 MB limit of other routes does not apply).
    const big = { ...structuredClone(bundle), padding: "x".repeat(10 * 1024 * 1024) };
    expect((await t.api("POST", "/api/bundles/inspect", big)).json.verified.chainOk).toBe(true);
  });
});

describe("launching", () => {
  it("hands the token to a browser through a one-use launch link", async () => {
    const t = await startTestServer();
    try {
      const url = t.server.launchUrl();
      expect(url).toMatch(new RegExp(`^${t.server.origin}/launch/[A-Za-z0-9_-]{40,}$`));
      expect(url).not.toContain(t.server.uiToken);
      const first = await fetch(url);
      expect(first.status).toBe(200);
      expect(first.headers.get("cache-control")).toBe("no-store");
      expect(await first.text()).toContain(JSON.stringify(t.server.uiUrl));
      const again = await fetch(url);
      expect(again.status).toBe(404);
      expect(await again.text()).not.toContain(t.server.uiToken);
    } finally {
      await t.cleanup();
    }
  });

  it("moves to the next free port when the first is taken", async () => {
    const first = await startTestServer();
    const config = { ...configFromEnv({ FLEDGE_HOME: join(first.dir, "home2") }, []), port: first.server.port };
    try {
      await expect(startServer(config)).rejects.toThrow(/in use/);
      const second = await startServer(config, { portFallback: 5 });
      try {
        expect(second.port).toBeGreaterThan(first.server.port);
        expect((await fetch(`${second.origin}/api/health`)).status).toBe(200);
      } finally {
        await second.close();
      }
    } finally {
      await first.cleanup();
    }
  });
});
