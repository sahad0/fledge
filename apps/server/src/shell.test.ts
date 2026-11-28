import type { FledgeEvent, TerminalInfo } from "@fledge/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  bashScript,
  cleanOutput,
  CommandTracker,
  MARKER_CODE,
  powershellScript,
  shellFlavor,
  zshFiles,
} from "./shellIntegration.ts";
import { demoWorkspace, openSocket, startTestServer, type TestServer } from "./test/helpers.ts";

const mark = (nonce: string, body: string) => `\x1b]${MARKER_CODE};${nonce};${body}\x07`;
const done = (nonce: string, exit: number, command: string) =>
  mark(nonce, `D;${exit};${Buffer.from(command).toString("base64")}`);

describe("CommandTracker", () => {
  it("hides markers, also split across chunks, and reports commands with their output", () => {
    const tracker = new CommandTracker("n1");
    const stream = `${mark("n1", "A")}PS> npm test${mark("n1", "B")}\r\n\x1b[32mok 1\x1b[m\r\nℹ pass 1\r\n${done("n1", 0, "npm test")}${mark("n1", "A")}PS> `;
    let visible = "";
    const commands = [];
    // One character at a time: the worst case for split sequences.
    for (const char of stream) {
      const result = tracker.feed(char, 1000);
      visible += result.visible;
      commands.push(...result.commands);
    }
    expect(visible).not.toContain("\x1b]6973");
    expect(cleanOutput(visible)).toBe("PS> npm test\nok 1\nℹ pass 1\nPS>");
    expect(commands).toEqual([{ command: "npm test", exitCode: 0, output: "ok 1\nℹ pass 1", startedAt: 1000, finishedAt: 1000 }]);
    expect(tracker.ready).toBe(true);
  });

  it("drops the prompt line when no start marker came, and ignores another nonce", () => {
    const tracker = new CommandTracker("n1");
    const { visible, commands } = tracker.feed(
      `${mark("n1", "A")}PS C:\\w> git status\r\nclean\r\n${mark("evil", "D;0;Zm9v")}${done("n1", 1, "git status")}`,
    );
    expect(visible).toBe("PS C:\\w> git status\r\nclean\r\n");
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ command: "git status", exitCode: 1, output: "clean" });
  });

  it("keeps only the last 16 KB of a command's output", () => {
    const tracker = new CommandTracker("n");
    tracker.feed(mark("n", "A") + "x" + mark("n", "B"));
    const { commands } = tracker.feed(`${"y".repeat(40_000)}\n${done("n", 0, "cat big")}`);
    expect(commands[0]!.output.length).toBe(16 * 1024);
  });
});

describe("shell scripts", () => {
  it("knows which shells it can integrate", () => {
    expect(["powershell.exe", "C:\\x\\pwsh.exe", "/bin/bash", "/usr/bin/zsh", "/usr/bin/fish"].map(shellFlavor)).toEqual([
      "powershell",
      "powershell",
      "bash",
      "zsh",
      null,
    ]);
  });

  it("writes the nonce into every script and leaves the user's own files to be sourced", () => {
    expect(powershellScript("abc")).toContain("$global:__fledgeNonce = 'abc'");
    expect(bashScript("abc")).toContain(`. "$HOME/.bashrc"`);
    expect(bashScript("abc")).toContain("__fledge_nonce='abc'");
    const zsh = zshFiles("abc", "/home/u");
    expect(zsh[".zshrc"]).toContain('. "/home/u/.zshrc"');
    expect(zsh[".zshenv"]).toContain('. "/home/u/.zshenv"');
  });
});

describe.runIf(process.platform === "win32")("commands typed in a PowerShell tab", () => {
  let t: TestServer;
  let sessionId: string;
  beforeAll(async () => {
    t = await startTestServer();
    sessionId = (await t.api("POST", "/api/sessions", { workspaceRoot: await demoWorkspace(t.dir) })).json.id;
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  const waitUntil = async <T>(probe: () => Promise<T | undefined>, timeoutMs = 60_000): Promise<T> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await probe();
      if (value !== undefined) return value;
      if (Date.now() > deadline) throw new Error("timed out");
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };

  it("records a passing and a failing command, with a hand-run test, and hides the markers", async () => {
    const { json: terminal } = (await t.api("POST", `/api/sessions/${sessionId}/terminals`, { kind: "shell" })) as { json: TerminalInfo };
    expect(terminal.commandCapture).toBe("pending");
    const socket = await openSocket(`${t.server.origin.replace("http", "ws")}/ws/terminals/${terminal.id}`, t.server.uiToken);
    await waitUntil(async () => {
      const { json } = await t.api("GET", `/api/sessions/${sessionId}/terminals`);
      return json.terminals[0].commandCapture === "active" ? true : undefined;
    });

    socket.socket.send(JSON.stringify({ type: "input", data: "Write-Output ('fledge' + '-ok')\r" }));
    const events = () => t.api("GET", `/api/sessions/${sessionId}/events?limit=2000`).then((r) => r.json.events as FledgeEvent[]);
    await waitUntil(async () => (await events()).find((event) => event.type === "command.run"));
    socket.socket.send(JSON.stringify({ type: "input", data: "npm test\r" }));
    const log = await waitUntil(async () => {
      const all = await events();
      return all.filter((event) => event.type === "command.run").length >= 2 ? all : undefined;
    });

    const [passing, failing] = log.filter((event) => event.type === "command.run");
    expect(passing).toMatchObject({
      source: "user",
      provider: null,
      data: { command: "Write-Output ('fledge' + '-ok')", exitCode: 0, failed: false, terminalId: terminal.id },
    });
    expect(String(passing!.data.output)).toContain("fledge-ok");
    expect(String(passing!.data.output)).not.toMatch(/\x1b/);
    expect(failing).toMatchObject({ source: "user", data: { command: "npm test", exitCode: 1, failed: true, terminalId: terminal.id } });
    expect(String(failing!.data.output)).toMatch(/fail \d/);
    const testRun = log.find((event) => event.type === "test.run")!;
    expect(testRun).toMatchObject({ source: "user", data: { origin: "user", ok: false, runner: "node", terminalId: terminal.id } });
    expect(testRun.data.failed).toBeGreaterThan(0);

    const shown = socket.messages
      .filter((message) => message.type === "output" || message.type === "snapshot")
      .map((message) => message.data)
      .join("");
    expect(shown).toContain("fledge-ok");
    expect(shown).not.toContain(`]${MARKER_CODE};`);
    socket.close();
  });
});
