import { existsSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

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
  type ShellFlavor,
} from "./shellIntegration.ts";
import { findExecutable } from "./tools.ts";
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

/** Every shell on this machine that Fledge can hook. Each is started through FLEDGE_SHELL. */
function hookableShells(): Array<{ name: string; file: string; flavor: ShellFlavor }> {
  const found: Array<{ name: string; file: string; flavor: ShellFlavor }> = [];
  const add = (name: string, file: string | null) => {
    const flavor = file === null ? null : shellFlavor(file);
    if (file !== null && flavor !== null && existsSync(file)) found.push({ name, file, flavor });
  };
  if (process.platform === "win32") {
    add("Windows PowerShell", findExecutable("powershell"));
    add("PowerShell 7", findExecutable("pwsh"));
    // Git for Windows' bash: a plain `bash` on PATH can be the WSL launcher.
    const git = findExecutable("git");
    if (git !== null) add("bash from Git for Windows", join(dirname(dirname(git)), "bin", "bash.exe"));
  } else {
    add("bash", findExecutable("bash"));
    add("zsh", findExecutable("zsh"));
    add("PowerShell 7", findExecutable("pwsh"));
  }
  return found;
}

const shells = hookableShells();

describe("shells to test", () => {
  it("finds every shell the run is meant to cover", () => {
    // CI names the shells its machine must have, so a missing one fails instead of being skipped.
    const required = (process.env.FLEDGE_TEST_SHELLS ?? "").split(",").filter((name) => name.length > 0);
    const have = shells.map((shell) => basename(shell.file).toLowerCase().replace(/\.exe$/, ""));
    expect(have).toEqual(expect.arrayContaining(required));
    expect(shells.length).toBeGreaterThan(0);
  });
});

describe.each(shells)("commands typed in a $name tab", ({ file, flavor }) => {
  let t: TestServer;
  let sessionId: string;
  let shellBefore: string | undefined;
  let histBefore: string | undefined;
  let histFileBefore: string | undefined;
  beforeAll(async () => {
    shellBefore = process.env.FLEDGE_SHELL;
    histBefore = process.env.HISTCONTROL;
    process.env.FLEDGE_SHELL = file;
    // The setting most Linux systems ship, under which bash keeps no repeated command in history.
    process.env.HISTCONTROL = "ignoreboth";
    // Ubuntu's system zshrc runs compinit, which stops to ask about folder permissions on CI machines.
    process.env.skip_global_compinit = "1";
    t = await startTestServer();
    // A history file from an earlier day. bash loads it after its startup file has run; its last
    // command was not typed in this tab and must never be recorded.
    histFileBefore = process.env.HISTFILE;
    process.env.HISTFILE = join(t.dir, "old-history");
    writeFileSync(process.env.HISTFILE, "echo typed-on-another-day\n");
    sessionId = (await t.api("POST", "/api/sessions", { workspaceRoot: await demoWorkspace(t.dir) })).json.id;
  });
  afterAll(async () => {
    if (shellBefore === undefined) delete process.env.FLEDGE_SHELL;
    else process.env.FLEDGE_SHELL = shellBefore;
    if (histBefore === undefined) delete process.env.HISTCONTROL;
    else process.env.HISTCONTROL = histBefore;
    if (histFileBefore === undefined) delete process.env.HISTFILE;
    else process.env.HISTFILE = histFileBefore;
    await t?.cleanup();
  });

  /** What the tab has shown so far, for the message of a wait that ran out. */
  let screen: () => string = () => "";
  const waitUntil = async <T>(what: string, probe: () => Promise<T | undefined>, timeoutMs = 60_000): Promise<T> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await probe();
      if (value !== undefined) return value;
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for ${what}; the tab showed ${JSON.stringify(screen().slice(-2000))}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };

  it("records each command, also one repeated straight away, and hides the markers", { timeout: 240_000 }, async () => {
    const { json: terminal } = (await t.api("POST", `/api/sessions/${sessionId}/terminals`, { kind: "shell" })) as { json: TerminalInfo };
    expect(terminal.commandCapture).toBe("pending");
    const socket = await openSocket(`${t.server.origin.replace("http", "ws")}/ws/terminals/${terminal.id}`, t.server.uiToken);
    // Answer "where is the cursor?" as the app's terminal does. Outside Windows PowerShell asks
    // at every prompt and reads rubbish as typed input when nothing replies.
    const answerCursorQuery = (data: unknown) => {
      if (typeof data === "string" && data.includes("\x1b[6n")) {
        socket.socket.send(JSON.stringify({ type: "input", data: "\x1b[1;1R" }));
      }
    };
    for (const message of socket.messages) answerCursorQuery(message.data);
    socket.socket.on("message", (raw) => answerCursorQuery(JSON.parse(String(raw)).data));
    screen = () =>
      socket.messages
        .filter((message) => message.type === "output" || message.type === "snapshot")
        .map((message) => message.data)
        .join("");
    await waitUntil("the first prompt", async () => {
      const { json } = await t.api("GET", `/api/sessions/${sessionId}/terminals`);
      return json.terminals[0].commandCapture === "active" ? true : undefined;
    });

    // The output is computed, so the echo of the typed line cannot stand in for it.
    const passingLine = flavor === "powershell" ? "Write-Output ('fledge-' + (1+1) + '-ok')" : 'echo "fledge-$((1+1))-ok"';
    const events = () => t.api("GET", `/api/sessions/${sessionId}/events?limit=2000`).then((r) => r.json.events as FledgeEvent[]);
    const commandRuns = async (count: number) =>
      waitUntil(`command ${count}`, async () => {
        const all = await events();
        return all.filter((event) => event.type === "command.run").length >= count ? all : undefined;
      });
    const type = (line: string) => socket.socket.send(JSON.stringify({ type: "input", data: `${line}\r` }));

    type(passingLine);
    await commandRuns(1);
    type("npm test");
    await commandRuns(2);
    // A repeated command must be recorded too: bash leaves duplicates out of its history by default.
    type("npm test");
    await commandRuns(3);
    // And recording carries on after a repeat.
    type(passingLine);
    const log = await commandRuns(4);

    const [passing, failing, again, last] = log.filter((event) => event.type === "command.run");
    expect(passing).toMatchObject({
      source: "user",
      provider: null,
      data: { command: passingLine, exitCode: 0, failed: false, terminalId: terminal.id },
    });
    expect(String(passing!.data.output)).toContain("fledge-2-ok");
    expect(String(passing!.data.output)).not.toMatch(/\x1b/);
    for (const run of [failing, again]) {
      expect(run).toMatchObject({ source: "user", data: { command: "npm test", exitCode: 1, failed: true, terminalId: terminal.id } });
      expect(String(run!.data.output)).toMatch(/fail \d/);
    }
    expect(last).toMatchObject({ data: { command: passingLine, exitCode: 0, failed: false } });
    expect(log.some((event) => JSON.stringify(event.data).includes("typed-on-another-day"))).toBe(false);
    const testRuns = log.filter((event) => event.type === "test.run");
    expect(testRuns).toHaveLength(2);
    expect(testRuns[0]).toMatchObject({ source: "user", data: { origin: "user", ok: false, runner: "node", terminalId: terminal.id } });
    expect(testRuns[0]!.data.failed).toBeGreaterThan(0);

    const shown = screen();
    expect(shown).toContain("fledge-2-ok");
    expect(shown).not.toContain(`]${MARKER_CODE};`);
    socket.close();
  });
});
