// Hand edits and commits are recorded when they happen, not at the end of the session: from a real
// shell tab, from outside Fledge (an editor, a script), and with the agent's own edits kept apart.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { FledgeEvent, TerminalInfo } from "@fledge/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { postEdit, preToolUse } from "./test/claudeFixtures.ts";
import { shellFlavor, type ShellFlavor } from "./shellIntegration.ts";
import { demoWorkspace, openSocket, startTestServer, type TestServer } from "./test/helpers.ts";
import { findExecutable } from "./tools.ts";

/** How soon a change made outside any recorded command must reach the log. */
const NOTICE_MS = 6_000;
const IDENTITY = ["-c", "user.name=Fledge test", "-c", "user.email=test@fledge.invalid", "-c", "commit.gpgsign=false"];

async function until<T>(what: string, probe: () => Promise<T | undefined>, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("changes made outside Fledge's own tools", () => {
  let t: TestServer;
  let sessionId: string;
  let workspace: string;
  const events = (): Promise<FledgeEvent[]> => t.api("GET", `/api/sessions/${sessionId}/events?limit=2000`).then((r) => r.json.events);
  const editsOf = async (path: string) => (await events()).filter((event) => event.type === "file.edit" && event.data.path === path);

  beforeAll(async () => {
    t = await startTestServer();
    workspace = await demoWorkspace(t.dir);
    sessionId = (await t.api("POST", "/api/sessions", { workspaceRoot: workspace })).json.id;
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("records a file an editor saves within seconds, stamped when Fledge noticed it", async () => {
    const before = new Date().toISOString();
    writeFileSync(join(workspace, "src", "outside.js"), "export const outside = 1;\n");
    const [edit] = await until("the outside edit", async () => {
      const found = await editsOf("src/outside.js");
      return found.length > 0 ? found : undefined;
    }, NOTICE_MS);
    expect(edit).toMatchObject({ source: "user", data: { actor: "human", additions: 1, deletions: 0 } });
    expect(edit!.ts >= before).toBe(true);
    expect(String(edit!.data.diff)).toContain("+export const outside = 1;");
    expect(t.server.service.store.requireSession(sessionId).status).toBe("recording");
  });

  it("records a save through a temporary file and a rename as one edit of the real file", async () => {
    const target = join(workspace, "src", "renamed.js");
    const temp = `${target}.tmp-4821`;
    writeFileSync(temp, "export const renamed = 2;\n");
    renameSync(temp, target);
    await until("the renamed file", async () => ((await editsOf("src/renamed.js")).length > 0 ? true : undefined), NOTICE_MS);
    await pause(2_000);
    expect(await editsOf("src/renamed.js")).toHaveLength(1);
    expect(JSON.stringify(await events())).not.toContain("tmp-4821");
  });

  it("records a burst of saves once, never the same change twice", async () => {
    const file = join(workspace, "src", "burst.js");
    for (let n = 1; n <= 5; n += 1) {
      writeFileSync(file, `export const n = ${n};\n`);
      await pause(60);
    }
    await until("the burst", async () => ((await editsOf("src/burst.js")).length > 0 ? true : undefined), NOTICE_MS);
    await pause(2_500);
    const edits = await editsOf("src/burst.js");
    expect(edits).toHaveLength(1);
    expect(String(edits[0]!.data.diff)).toContain("+export const n = 5;");
    // Nothing new happened, so nothing more is recorded later, also not at the end.
    await t.api("POST", `/api/sessions/${sessionId}/end`).catch(() => undefined);
    expect(await editsOf("src/burst.js")).toHaveLength(1);
  });
});

describe("an agent's edit while Fledge watches", () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("stays the agent's, even when the file changes long before the agent's tool reports", async () => {
    const workspace = await demoWorkspace(join(t.dir, "agent"));
    const sessionId = (await t.api("POST", "/api/sessions", { workspaceRoot: workspace })).json.id as string;
    const hook = async (payload: unknown) => {
      const url = `${t.server.origin}/hooks/claude/${t.server.service.store.hookToken(sessionId)}`;
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      expect(response.status).toBe(204);
    };
    const file = join(workspace, "src", "cart.js");
    const before = readFileSync(file, "utf8");
    const after = `${before}// agent was here\n`;
    await hook(preToolUse(workspace, "Edit", { file_path: file, old_string: "x", new_string: "y" }, "toolu_slow"));
    writeFileSync(file, after);
    // Longer than Fledge waits before it looks at a changed file.
    await pause(3_500);
    await hook(postEdit(workspace, file, before, after, "", "// agent was here\n", "toolu_slow"));
    await pause(2_500);
    const edits = t.server.service.store.allEvents(sessionId).filter((event) => event.type === "file.edit" && event.data.path === "src/cart.js");
    expect(edits.map((event) => event.data.actor)).toEqual(["agent"]);
  });
});

describe("commits made by any means", () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("records a commit made outside any recorded command within seconds", async () => {
    const workspace = await demoWorkspace(join(t.dir, "commit"));
    const sessionId = (await t.api("POST", "/api/sessions", { workspaceRoot: workspace })).json.id as string;
    writeFileSync(join(workspace, "NOTES.md"), "notes\n");
    execFileSync("git", [...IDENTITY, "add", "-A"], { cwd: workspace, stdio: "ignore" });
    execFileSync("git", [...IDENTITY, "commit", "--quiet", "-m", "Notes from an editor's git panel"], { cwd: workspace, stdio: "ignore" });
    const commit = await until("the commit", async () => {
      const found = t.server.service.store.allEvents(sessionId).find((event) => event.type === "git.commit");
      return found;
    }, NOTICE_MS);
    expect(commit.data).toMatchObject({ message: "Notes from an editor's git panel", origin: "detected" });
    expect(t.server.service.store.requireSession(sessionId).status).toBe("recording");
  });
});

/** The first shell on this machine Fledge can hook, as shell.test.ts finds them. */
function firstShell(): { file: string; flavor: ShellFlavor } | null {
  const candidates =
    process.platform === "win32"
      ? [findExecutable("powershell"), findExecutable("pwsh")]
      : [findExecutable("bash"), findExecutable("zsh"), findExecutable("pwsh")];
  for (const file of candidates) {
    const flavor = file === null ? null : shellFlavor(file);
    if (file !== null && flavor !== null && existsSync(file)) return { file, flavor };
  }
  return null;
}

const shell = firstShell();

describe.skipIf(shell === null)("a real shell tab", () => {
  let t: TestServer;
  let sessionId: string;
  let workspace: string;
  let shellBefore: string | undefined;
  beforeAll(async () => {
    shellBefore = process.env.FLEDGE_SHELL;
    process.env.FLEDGE_SHELL = shell!.file;
    process.env.skip_global_compinit = "1";
    t = await startTestServer();
    workspace = await demoWorkspace(t.dir);
    sessionId = (await t.api("POST", "/api/sessions", { workspaceRoot: workspace })).json.id;
  });
  afterAll(async () => {
    if (shellBefore === undefined) delete process.env.FLEDGE_SHELL;
    else process.env.FLEDGE_SHELL = shellBefore;
    await t?.cleanup();
  });

  it("records files written and commits made in a tab as they happen", { timeout: 240_000 }, async () => {
    const powershell = shell!.flavor === "powershell";
    const { json: terminal } = (await t.api("POST", `/api/sessions/${sessionId}/terminals`, { kind: "shell" })) as { json: TerminalInfo };
    const socket = await openSocket(`${t.server.origin.replace("http", "ws")}/ws/terminals/${terminal.id}`, t.server.uiToken);
    const answerCursorQuery = (data: unknown) => {
      if (typeof data === "string" && data.includes("\x1b[6n")) socket.socket.send(JSON.stringify({ type: "input", data: "\x1b[1;1R" }));
    };
    for (const message of socket.messages) answerCursorQuery(message.data);
    socket.socket.on("message", (raw) => answerCursorQuery(JSON.parse(String(raw)).data));
    await until("the first prompt", async () => {
      const { json } = await t.api("GET", `/api/sessions/${sessionId}/terminals`);
      return json.terminals[0].commandCapture === "active" ? true : undefined;
    }, 60_000);

    const log = () => t.server.service.store.allEvents(sessionId);
    const type = (line: string) => socket.socket.send(JSON.stringify({ type: "input", data: `${line}\r` }));
    const commandCount = () => log().filter((event) => event.type === "command.run").length;
    const run = async (line: string) => {
      const count = commandCount();
      type(line);
      await until(`"${line}" to finish`, async () => (commandCount() > count ? true : undefined), 60_000);
    };
    const write = (file: string, text: string) => (powershell ? `Set-Content ${file} '${text}'` : `printf '%s\\n' '${text}' > ${file}`);
    const commit = (args: string) => `git -c user.name="Sam Rivera" -c user.email=sam@example.test -c commit.gpgsign=false commit ${args}`;
    const commitsAtLeast = (count: number) =>
      until(`${count} commits`, async () => {
        const found = log().filter((event) => event.type === "git.commit");
        return found.length >= count ? found : undefined;
      }, 15_000);
    const seq = (type: string, match: (event: FledgeEvent) => boolean = () => true) => log().find((event) => event.type === type && match(event))?.seq;

    await run(write("add.mjs", "export const add = (a, b) => a - b;"));
    // Recorded with the command that wrote it, before anything typed later.
    const written = seq("file.edit", (event) => event.data.path === "add.mjs");
    expect(written, "the file written from the tab").toBeDefined();
    expect(log().find((event) => event.seq === written)).toMatchObject({ source: "user", data: { actor: "human" } });

    await run("git add -A");
    await run(commit('-m "Fix add: sum, not difference"'));
    const first = await commitsAtLeast(1);
    expect(first).toHaveLength(1);
    expect(first[0]!.data).toMatchObject({ message: "Fix add: sum, not difference", origin: "user", terminalId: terminal.id });
    expect(first[0]!.seq).toBeGreaterThan(written!);

    await run(commit('--amend -m "Fix add, amended"'));
    const amended = await commitsAtLeast(2);
    expect(amended).toHaveLength(2);
    expect(amended[1]!.data).toMatchObject({ message: "Fix add, amended" });
    expect(amended[1]!.data.sha).not.toBe(amended[0]!.data.sha);

    // Nothing to commit: no commit is recorded.
    await run(commit('-m "nothing here"'));
    await pause(1_500);
    expect(log().filter((event) => event.type === "git.commit")).toHaveLength(2);

    // Two commits in one command line.
    const sep = powershell ? ";" : " &&";
    await run(
      [write("one.txt", "1"), "git add -A", commit("-m one"), write("two.txt", "2"), "git add -A", commit("-m two")].join(`${sep} `),
    );
    const all = (await commitsAtLeast(4)).map((event) => event.data.message);
    expect(all).toEqual(["Fix add: sum, not difference", "Fix add, amended", "one", "two"]);
    for (const path of ["one.txt", "two.txt"]) expect(seq("file.edit", (event) => event.data.path === path), path).toBeDefined();
    expect(t.server.service.store.requireSession(sessionId).status).toBe("recording");
    socket.close();
    expect(dirname(workspace)).toBeTruthy();
  });
});
