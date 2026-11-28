import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { userPromptSubmit } from "./test/claudeFixtures.ts";
import { demoWorkspace, openSocket, startTestServer, type TestServer } from "./test/helpers.ts";

const LEAK_PROBE = "fledge-should-never-leak";

describe("terminals", () => {
  let t: TestServer;
  let sessionId: string;
  const previous = process.env.FLEDGE_MCP_TOKEN;

  beforeAll(async () => {
    // The server process holds a FLEDGE_* secret in its env; children must not inherit it.
    process.env.FLEDGE_MCP_TOKEN = LEAK_PROBE;
    t = await startTestServer();
    const workspace = await demoWorkspace(t.dir);
    sessionId = (await t.api("POST", "/api/sessions", { workspaceRoot: workspace })).json.id;
  });
  afterAll(async () => {
    if (previous === undefined) delete process.env.FLEDGE_MCP_TOKEN;
    else process.env.FLEDGE_MCP_TOKEN = previous;
    await t?.cleanup();
  });

  it("reports which agent CLIs are installed", async () => {
    const { json } = await t.api("GET", "/api/tools");
    const kinds = json.tools.map((tool: any) => tool.kind);
    expect(kinds).toEqual(["claude", "codex", "gemini", "shell"]);
    const refreshed = await t.api("GET", "/api/tools?refresh=1");
    expect(refreshed.json.tools.map((tool: any) => tool.kind)).toEqual(kinds);
    expect(json.tools.find((tool: any) => tool.kind === "shell").installed).toBe(true);
    for (const tool of json.tools) {
      expect(typeof tool.installed).toBe("boolean");
      if (!tool.installed) expect(tool.version).toBeNull();
      // Install hints only for what is missing, and never for the built-in shell.
      if (tool.installed) {
        expect(tool).toMatchObject({ installCommand: null, installUrl: null });
      } else {
        expect(tool.installCommand).toMatch(/^npm install -g /);
        expect(tool.installUrl).toMatch(/^https:\/\//);
      }
    }
  });

  it("refuses to launch a tool that is not installed", async () => {
    const { json: tools } = await t.api("GET", "/api/tools");
    const missing = tools.tools.find((tool: any) => !tool.installed);
    if (missing === undefined) return; // every CLI is installed on this machine
    const { status, json } = await t.api("POST", `/api/sessions/${sessionId}/terminals`, { kind: missing.kind });
    expect(status).toBe(400);
    expect(json.error.code).toBe("tool_not_installed");
  });

  it("runs a shell, streams its output, scrubs secrets from its env, and records the launch", async () => {
    const { status, json: terminal } = await t.api("POST", `/api/sessions/${sessionId}/terminals`, {
      kind: "shell",
      cols: 100,
      rows: 30,
    });
    expect(status).toBe(201);
    expect(terminal).toMatchObject({ kind: "shell", status: "running", cols: 100, rows: 30 });

    const socket = await openSocket(`${t.server.origin.replace("http", "ws")}/ws/terminals/${terminal.id}`, t.server.uiToken);
    await socket.waitFor((message) => message.type === "snapshot");
    socket.socket.send(JSON.stringify({ type: "resize", cols: 120, rows: 40 }));

    const command =
      process.platform === "win32"
        ? `Write-Output ("marker-" + (6*7) + " leak=[" + $env:FLEDGE_MCP_TOKEN + "]")\r`
        : `echo "marker-$((6*7)) leak=[$FLEDGE_MCP_TOKEN]"\r`;
    socket.socket.send(JSON.stringify({ type: "input", data: command }));
    let output = "";
    await socket.waitFor((message) => {
      if (message.type === "output") output += message.data;
      return /marker-42 leak=\[[^\]]*\]/.test(output);
    });
    expect(output).toMatch(/marker-42 leak=\[\]/);
    expect(output).not.toContain(LEAK_PROBE);

    const { json: list } = await t.api("GET", `/api/sessions/${sessionId}/terminals`);
    expect(list.terminals[0]).toMatchObject({ id: terminal.id, cols: 120, rows: 40 });

    const { json: page } = await t.api("GET", `/api/sessions/${sessionId}/events`);
    const launch = page.events.find((event: any) => event.type === "tool.call");
    expect(launch).toMatchObject({
      source: "user",
      data: { tool: "launch:shell", itemId: terminal.id, terminalId: terminal.id },
    });

    // Hooks posted to a terminal's own URL carry its id; an unknown terminal id is dropped.
    const token = t.server.service.store.hookToken(sessionId);
    const post = (suffix: string, prompt: string, promptId: string) =>
      fetch(`${t.server.origin}/hooks/claude/${token}${suffix}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(userPromptSubmit(t.dir, prompt, promptId)),
      });
    expect((await post(`/${terminal.id}`, "from the terminal", "p-term")).status).toBe(204);
    expect((await post("/not-a-terminal", "from nowhere", "p-none")).status).toBe(204);
    expect((await post("", "old-style url", "p-old")).status).toBe(204);
    const { json: after } = await t.api("GET", `/api/sessions/${sessionId}/events`);
    const prompts = after.events.filter((event: any) => event.type === "prompt.submitted");
    expect(prompts.map((event: any) => [event.data.text, event.data.terminalId ?? null])).toEqual([
      ["from the terminal", terminal.id],
      ["from nowhere", null],
      ["old-style url", null],
    ]);

    const killed = await t.api("DELETE", `/api/sessions/${sessionId}/terminals/${terminal.id}`);
    expect(killed.status).toBe(200);
    await socket.waitFor((message) => message.type === "exit");
    socket.close();
  });

  it("rejects terminal sockets without the UI token", async () => {
    await expect(openSocket(`${t.server.origin.replace("http", "ws")}/ws/terminals/x`, "wrong")).rejects.toThrow(/401/);
  });
});
