import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DELETE_ALL_CONFIRMATION, type FledgeEvent, type ReportBundle, type SessionDetail } from "@fledge/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { postBash, postEdit, preToolUse, userPromptSubmit } from "./test/claudeFixtures.ts";
import { demoWorkspace, gitCommitAll, startTestServer, type TestServer } from "./test/helpers.ts";

const SECRET = "hunter2-very-private";

async function newSession(t: TestServer, name: string): Promise<{ session: SessionDetail; workspace: string }> {
  const workspace = await demoWorkspace(join(t.dir, name));
  const { json } = await t.api("POST", "/api/sessions", { workspaceRoot: workspace });
  return { session: json, workspace };
}

const hookTo = (t: TestServer, sessionId: string) => async (payload: unknown) => {
  const url = `${t.server.origin}/hooks/claude/${t.server.service.store.hookToken(sessionId)}`;
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  expect(response.status).toBe(204);
};

const eventsOf = async (t: TestServer, id: string): Promise<FledgeEvent[]> =>
  (await t.api("GET", `/api/sessions/${id}/events?limit=2000`)).json.events;

describe("deleting sessions", () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("deletes an ended session and everything stored with it, never a recording one", async () => {
    const { session } = await newSession(t, "a");
    await t.api("POST", `/api/sessions/${session.id}/notes`, { text: "mine" });
    const files = join(t.dir, "home", "sessions", session.id);
    mkdirSync(files, { recursive: true });
    writeFileSync(join(files, "claude-settings-x.json"), "{}");

    const early = await t.api("DELETE", `/api/sessions/${session.id}`);
    expect(early).toMatchObject({ status: 409, json: { error: { code: "session_recording" } } });

    await t.api("POST", `/api/sessions/${session.id}/end`);
    const { status, json } = await t.api("DELETE", `/api/sessions/${session.id}`);
    expect(status).toBe(200);
    expect(json).toEqual({ sessionId: session.id, deleted: true });
    expect((await t.api("GET", `/api/sessions/${session.id}`)).json.error.code).toBe("session_not_found");
    expect((await t.api("DELETE", `/api/sessions/${session.id}`)).status).toBe(404);
    expect(existsSync(files)).toBe(false);

    const db = new DatabaseSync(join(t.dir, "home", "fledge.sqlite"));
    try {
      for (const table of ["events", "notes", "snapshots", "recorded_items"]) {
        expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE session = ?`).get(session.id), table).toEqual({ n: 0 });
      }
    } finally {
      db.close();
    }
  });

  it("still refuses to change or delete a single event", async () => {
    const { session } = await newSession(t, "b");
    await t.api("POST", `/api/sessions/${session.id}/end`);
    const db = new DatabaseSync(join(t.dir, "home", "fledge.sqlite"));
    try {
      expect(() => db.prepare("DELETE FROM events WHERE session = ? AND seq = 1").run(session.id)).toThrow(/append-only/);
      expect(() => db.prepare("DELETE FROM events WHERE session = ?").run(session.id)).toThrow(/append-only/);
      expect(() => db.prepare("UPDATE events SET ts = 'x' WHERE session = ?").run(session.id)).toThrow(/append-only/);
    } finally {
      db.close();
    }
    expect((await t.api("GET", `/api/sessions/${session.id}/verify`)).json.ok).toBe(true);
  });

  it("deletes everything only with the exact confirmation, and leaves practice workspaces alone", async () => {
    const recording = await newSession(t, "c");
    await t.api("POST", `/api/sessions/${recording.session.id}/terminals`, { kind: "shell" });
    const practice = (await t.api("POST", "/api/tasks/library/cart-totals/workspaces")).json.workspaceRoot as string;

    expect((await t.api("DELETE", "/api/sessions")).json.error.code).toBe("bad_request");
    expect((await t.api("DELETE", "/api/sessions", { confirm: "yes" })).json.error.code).toBe("bad_request");
    expect((await t.api("GET", "/api/sessions")).json.sessions.length).toBeGreaterThan(0);

    const { status, json } = await t.api("DELETE", "/api/sessions", { confirm: DELETE_ALL_CONFIRMATION });
    expect(status).toBe(200);
    expect(json.deletedSessions).toBe(2);
    expect((await t.api("GET", "/api/sessions")).json.sessions).toEqual([]);
    expect(existsSync(join(t.dir, "home", "sessions"))).toBe(false);
    expect(existsSync(join(practice, "fledge.task.json"))).toBe(true);
    expect(existsSync(join(recording.workspace, "src", "cart.js"))).toBe(true);
  });
});

describe("deleted data leaves the database files", () => {
  const databaseBytes = (home: string) =>
    ["fledge.sqlite", "fledge.sqlite-wal", "fledge.sqlite-shm", "fledge.sqlite-journal"]
      .map((name) => join(home, name))
      .filter((file) => existsSync(file))
      .map((file) => readFileSync(file).toString("latin1"))
      .join("\n");

  it("deleting or rewriting a note removes its old text while Fledge keeps running", async () => {
    const t = await startTestServer();
    const home = join(t.dir, "home");
    const first = `fledge-note-${Math.random().toString(36).slice(2)}-first`;
    const second = `fledge-note-${Math.random().toString(36).slice(2)}-second`;
    try {
      const { session } = await newSession(t, "w");
      const created = await t.api("POST", `/api/sessions/${session.id}/notes`, { text: `Draft about ${first}` });
      const noteId = created.json.id as string;
      expect(databaseBytes(home).includes(first), "note written").toBe(true);

      expect((await t.api("PATCH", `/api/sessions/${session.id}/notes/${noteId}`, { text: `Now about ${second}` })).status).toBe(200);
      expect(databaseBytes(home).includes(first), "old text left after an edit").toBe(false);
      expect(databaseBytes(home).includes(second), "new text written").toBe(true);

      expect((await t.api("DELETE", `/api/sessions/${session.id}/notes/${noteId}`)).status).toBe(200);
      expect(databaseBytes(home).includes(second), "text left after deleting the note").toBe(false);
    } finally {
      await t.server.close();
      rmSync(t.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  for (const how of ["one session", "everything"] as const) {
    it(`deleting ${how} removes its bytes from the database and its write-ahead log`, async () => {
      const t = await startTestServer();
      const home = join(t.dir, "home");
      const marker = `fledge-marker-${Math.random().toString(36).slice(2)}-${how.replace(" ", "-")}`;
      let closed = false;
      try {
        const { session, workspace } = await newSession(t, "w");
        // The marker in a prompt, a note, a hand edit's diff and the stored file copies.
        await hookTo(t, session.id)(userPromptSubmit(workspace, `Please handle ${marker} carefully.`, "p-marker"));
        await t.api("POST", `/api/sessions/${session.id}/notes`, { text: `My note on ${marker}` });
        await t.api("PUT", `/api/sessions/${session.id}/files/content`, { path: "src/marker.js", content: `// ${marker}\n` });
        const other = how === "one session" ? await newSession(t, "keep") : null;
        await t.api("POST", `/api/sessions/${session.id}/end`);
        expect(databaseBytes(home).includes(marker), "marker written before deletion").toBe(true);

        const deleted =
          how === "one session"
            ? await t.api("DELETE", `/api/sessions/${session.id}`)
            : await t.api("DELETE", "/api/sessions", { confirm: DELETE_ALL_CONFIRMATION });
        expect(deleted.status).toBe(200);
        await t.server.close();
        closed = true;

        const bytes = databaseBytes(home);
        expect(bytes.length).toBeGreaterThan(0);
        expect(bytes.includes(marker), "marker left in the database files").toBe(false);
        // UTF-16 too, in case anything stored text that way.
        expect(bytes.includes(Buffer.from(marker, "utf16le").toString("latin1")), "UTF-16 marker left").toBe(false);

        const db = new DatabaseSync(join(home, "fledge.sqlite"));
        try {
          expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
          const left = (db.prepare("SELECT id FROM sessions").all() as Array<{ id: string }>).map((row) => row.id);
          expect(left).toEqual(other === null ? [] : [other.session.id]);
        } finally {
          db.close();
        }
      } finally {
        if (!closed) await t.server.close();
        rmSync(t.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    });
  }
});

describe("secrets and paths in the log", () => {
  let t: TestServer;
  let session: SessionDetail;
  let workspace: string;

  beforeAll(async () => {
    t = await startTestServer();
    workspace = await demoWorkspace(t.dir);
    writeFileSync(join(workspace, ".env"), `DB_HOST=localhost\nDB_PASSWORD=${SECRET}\n`);
    writeFileSync(join(workspace, ".gitignore"), "node_modules\n");
    gitCommitAll(workspace, "Add env");
    session = (await t.api("POST", "/api/sessions", { workspaceRoot: workspace })).json;
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  const snapshotTexts = () => {
    const db = new DatabaseSync(join(t.dir, "home", "fledge.sqlite"));
    try {
      return (db.prepare("SELECT path, content FROM snapshots WHERE session = ?").all(session.id) as Array<{ path: string; content: Uint8Array | null }>).map(
        (row) => ({ path: row.path, text: row.content === null ? null : Buffer.from(row.content).toString("utf8") }),
      );
    } finally {
      db.close();
    }
  };

  it("keeps no copy of a secret file, but still records changes to it with line counts", async () => {
    const env = snapshotTexts().filter((row) => row.path === ".env");
    expect(env.length).toBe(2); // start and last
    for (const row of env) expect(row.text).not.toContain(SECRET);

    const write = await t.api("PUT", `/api/sessions/${session.id}/files/content`, {
      path: ".env",
      content: `DB_HOST=localhost\nDB_PASSWORD=${SECRET}-changed\nDEBUG=1\n`,
    });
    expect(write.json).toMatchObject({ additions: 2, deletions: 1 });
    const edit = (await eventsOf(t, session.id)).find((event) => event.seq === write.json.seq)!;
    expect(edit.data).toMatchObject({ path: ".env", actor: "human", diff: null, additions: 2, deletions: 1 });

    // An agent editing it: path kept, content withheld everywhere.
    const hook = hookTo(t, session.id);
    const envPath = join(workspace, ".env");
    const before = readFileSync(envPath, "utf8");
    const after = before.replace("DEBUG=1", `API_TOKEN=${SECRET}`);
    await hook(preToolUse(workspace, "Edit", { file_path: envPath, old_string: "DEBUG=1", new_string: `API_TOKEN=${SECRET}` }, "toolu_env"));
    writeFileSync(envPath, after);
    await hook(postEdit(workspace, envPath, before, after, "DEBUG=1", `API_TOKEN=${SECRET}`, "toolu_env"));
    const log = await eventsOf(t, session.id);
    expect(JSON.stringify(log)).not.toContain(SECRET);
    const agentEdit = log.find((event) => event.type === "file.edit" && event.data.actor === "agent")!;
    expect(agentEdit.data).toMatchObject({ path: ".env", diff: null, additions: 1, deletions: 1 });
    // The agent's report of the file matched what Fledge knew, so no phantom human edit came first.
    expect(log.filter((event) => event.type === "file.edit" && event.data.actor === "human")).toHaveLength(1);
    const call = log.find((event) => event.type === "tool.call" && event.data.itemId === "toolu_env")!;
    expect(call.data.input).toEqual({ file_path: ".env", content: "[secret file content withheld]" });
  });

  it("redacts secrets in the diffs of ordinary files", async () => {
    const key = `sk-ant-${"a1".repeat(20)}`;
    const write = await t.api("PUT", `/api/sessions/${session.id}/files/content`, {
      path: "src/config.js",
      content: `export const key = "${key}";\n`,
    });
    const edit = (await eventsOf(t, session.id)).find((event) => event.seq === write.json.seq)!;
    expect(String(edit.data.diff)).toContain("[REDACTED]");
    expect(String(edit.data.diff)).not.toContain(key);
  });

  it("replaces the workspace and home paths before hashing and exports only the folder name", async () => {
    const hook = hookTo(t, session.id);
    const cart = join(workspace, "src", "cart.js");
    await hook(userPromptSubmit(workspace, `Look at ${cart} and run the tests in ${workspace}.`, "p-paths"));
    await hook(preToolUse(workspace, "Read", { file_path: cart }, "toolu_read"));
    await hook(postBash(workspace, `cd "${workspace}" && npm test`, "ℹ tests 2\nℹ pass 2\nℹ fail 0\n", "toolu_test"));

    const log = await eventsOf(t, session.id);
    const text = JSON.stringify(log).toLowerCase();
    const forms = (path: string) => [path, path.replaceAll("\\", "/"), JSON.stringify(path).slice(1, -1)].map((form) => form.toLowerCase());
    for (const form of [...forms(workspace), ...forms(homedir())]) expect(text).not.toContain(form);

    expect(log[0]!.data.workspaceRoot).toBe("<workspace>");
    const prompt = log.find((event) => event.type === "prompt.submitted")!;
    expect(prompt.data.text).toBe(`Look at <workspace>${cart.slice(workspace.length)} and run the tests in <workspace>.`);
    expect(log.find((event) => event.data.itemId === "toolu_read")!.data.input).toEqual({ file_path: "src/cart.js" });
    const command = log.find((event) => event.type === "command.run" && event.data.itemId === "toolu_test")!;
    expect(command.data.command).toBe('cd "<workspace>" && npm test');
    // Detection ran on the real command, and the stored one still reads as a test run.
    expect(log.find((event) => event.type === "test.run" && event.data.itemId === "toolu_test")!.data).toMatchObject({ ok: true, passed: 2 });

    // The real path still drives the server: the task's tests run in the workspace.
    expect((await t.api("POST", `/api/sessions/${session.id}/tests`)).json.command).toBe("npm test");
    expect((await t.api("GET", `/api/sessions/${session.id}/verify`)).json.ok).toBe(true);

    const { json: detail } = await t.api("GET", `/api/sessions/${session.id}`);
    expect(detail).toMatchObject({ workspaceRoot: workspace, workspaceName: "workspace" });
    const bundle = (await t.api("GET", `/api/sessions/${session.id}/bundle`)).json as ReportBundle;
    expect(bundle.session).toMatchObject({ workspaceRoot: "workspace", workspaceName: "workspace" });
    expect(bundle.report.session.workspaceRoot).toBe("workspace");
    const exported = JSON.stringify(bundle).toLowerCase();
    for (const form of [...forms(workspace), ...forms(homedir())]) expect(exported).not.toContain(form);
    expect((await t.api("POST", "/api/bundles/inspect", bundle)).json.verified).toMatchObject({ chainOk: true, reportMatches: true });
  });

  it("drops the stored file copies when the session ends", async () => {
    expect(snapshotTexts().some((row) => row.text !== null)).toBe(true);
    await t.api("POST", `/api/sessions/${session.id}/end`);
    const rows = snapshotTexts();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.text === null)).toBe(true);
    const { json } = await t.api("GET", `/api/sessions/${session.id}/changes`);
    // Without the start copy only the hashes remain: the change is listed, with no diff.
    expect(json.files.find((file: any) => file.path === ".env")).toMatchObject({ status: "modified", diff: null, additions: null });
  });
});
