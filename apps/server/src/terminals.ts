import { randomUUID } from "node:crypto";
import { chmodSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import type { TerminalInfo, TerminalKind, TerminalServerMessage } from "@fledge/core";
import { spawn as spawnPty, type IPty } from "node-pty";

import { childEnv } from "./config.ts";
import { CommandTracker, type FinishedCommand } from "./shellIntegration.ts";

const SCROLLBACK_CHARS = 256 * 1024;

interface Terminal {
  info: TerminalInfo;
  readonly pty: IPty;
  scrollback: string;
  readonly listeners: Set<(message: TerminalServerMessage) => void>;
  /** Settles when node-pty reports the process gone. */
  readonly exited: Promise<void>;
}

export interface StartTerminal {
  /** Chosen by the caller when something must name the terminal before it starts. */
  readonly id?: string;
  readonly sessionId: string;
  readonly kind: TerminalKind;
  readonly title: string;
  readonly cwd: string;
  readonly file: string;
  /** An array, or on Windows a pre-quoted command line. */
  readonly args: string[] | string;
  readonly cols: number;
  readonly rows: number;
  /** Extra environment for the child (after the FLEDGE_* scrub). */
  readonly env?: Record<string, string>;
  /**
   * Shell tabs only: the prompt-hook nonce to read command markers with (null when the shell could
   * not be integrated), and where finished commands go.
   */
  readonly capture?: {
    readonly nonce: string | null;
    readonly onCommand: (terminal: TerminalInfo, command: FinishedCommand) => void;
  };
}

/**
 * On macOS node-pty starts every process through a small `spawn-helper` program. Some installs
 * unpack it without its execute bit, and then no terminal can start ("posix_spawnp failed").
 */
function makeSpawnHelperExecutable(): void {
  if (process.platform === "win32") return;
  try {
    // In the packaged desktop app node-pty resolves inside app.asar, but its native files are
    // unpacked next to it, where node-pty itself looks for the helper.
    const root = unpackedPath(dirname(dirname(createRequire(import.meta.url).resolve("node-pty"))));
    const helpers = [
      join(root, "build", "Release", "spawn-helper"),
      join(root, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"),
    ];
    for (const helper of helpers) if (existsSync(helper)) chmodSync(helper, 0o755);
  } catch (error) {
    console.warn(`Fledge: could not prepare the terminal helper: ${error instanceof Error ? error.message : String(error)}`);
  }
}
makeSpawnHelperExecutable();

/** The real location of a file Electron packaging moved out of `app.asar` (a no-op elsewhere). */
export function unpackedPath(path: string): string {
  return path.replace(/([\\/])app\.asar(?=[\\/]|$)/, "$1app.asar.unpacked");
}

/**
 * node-pty on Windows can throw from its own agent while closing a terminal that already exited.
 * Such an error must not take the recording server down with it.
 */
export function isTerminalCloseError(error: unknown): error is Error {
  return error instanceof Error && error.stack?.includes("windowsPtyAgent") === true;
}

/** How long a shell has to report its first prompt before its tab counts as not recorded. */
export const CAPTURE_READY_MS = 20_000;

/** Pseudo-terminals for agents and shells. They live in memory and die with the server. */
export class TerminalManager {
  readonly #terminals = new Map<string, Terminal>();

  start(options: StartTerminal): TerminalInfo {
    const pty = spawnPty(options.file, options.args, {
      name: "xterm-256color",
      cols: options.cols,
      rows: options.rows,
      cwd: options.cwd,
      // Never the UI or MCP token: childEnv drops every FLEDGE_* variable.
      env: childEnv({ TERM: "xterm-256color", COLORTERM: "truecolor", ...options.env }),
    });
    const terminal: Terminal = {
      info: {
        id: options.id ?? randomUUID(),
        sessionId: options.sessionId,
        kind: options.kind,
        title: options.title,
        pid: pty.pid,
        cols: options.cols,
        rows: options.rows,
        status: "running",
        exitCode: null,
        createdAt: new Date().toISOString(),
        commandCapture:
          options.capture === undefined ? null : options.capture.nonce === null ? "unavailable" : "pending",
      },
      pty,
      scrollback: "",
      listeners: new Set(),
      exited: new Promise<void>((resolve) => pty.onExit(() => resolve())),
    };
    this.#terminals.set(terminal.info.id, terminal);
    const capture = options.capture;
    const tracker = capture?.nonce == null ? null : new CommandTracker(capture.nonce);
    const readyTimer =
      tracker === null
        ? null
        : setTimeout(() => {
            if (terminal.info.commandCapture === "pending") {
              terminal.info = { ...terminal.info, commandCapture: "unavailable" };
            }
          }, CAPTURE_READY_MS);
    readyTimer?.unref();
    pty.onData((raw) => {
      let data = raw;
      if (tracker !== null) {
        const { visible, commands } = tracker.feed(raw);
        data = visible;
        if (tracker.ready && terminal.info.commandCapture !== "active") {
          terminal.info = { ...terminal.info, commandCapture: "active" };
        }
        for (const command of commands) {
          try {
            capture!.onCommand(terminal.info, command);
          } catch (error) {
            console.error(error);
          }
        }
      }
      if (data === "") return;
      terminal.scrollback = (terminal.scrollback + data).slice(-SCROLLBACK_CHARS);
      for (const listener of terminal.listeners) listener({ type: "output", data });
    });
    pty.onExit(({ exitCode, signal }) => {
      if (readyTimer !== null) clearTimeout(readyTimer);
      terminal.info = { ...terminal.info, status: "exited", exitCode };
      for (const listener of terminal.listeners) listener({ type: "exit", exitCode, signal: signal ?? null });
    });
    return terminal.info;
  }

  get(id: string): TerminalInfo | null {
    return this.#terminals.get(id)?.info ?? null;
  }

  list(sessionId: string): TerminalInfo[] {
    return [...this.#terminals.values()]
      .map((terminal) => terminal.info)
      .filter((info) => info.sessionId === sessionId);
  }

  /** Subscribes to a terminal; the listener first gets a snapshot of recent output. */
  attach(id: string, listener: (message: TerminalServerMessage) => void): (() => void) | null {
    const terminal = this.#terminals.get(id);
    if (terminal === undefined) return null;
    listener({ type: "snapshot", data: terminal.scrollback, terminal: terminal.info });
    terminal.listeners.add(listener);
    return () => terminal.listeners.delete(listener);
  }

  write(id: string, data: string): void {
    const terminal = this.#terminals.get(id);
    if (terminal?.info.status === "running") terminal.pty.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const terminal = this.#terminals.get(id);
    if (terminal?.info.status !== "running") return;
    terminal.pty.resize(cols, rows);
    terminal.info = { ...terminal.info, cols, rows };
  }

  /** Stops the terminal's process (the PID node-pty started). */
  kill(id: string): TerminalInfo | null {
    const terminal = this.#terminals.get(id);
    if (terminal === undefined) return null;
    if (terminal.info.status === "running") {
      try {
        terminal.pty.kill();
      } catch {
        // Already exited.
      }
    }
    return terminal.info;
  }

  killSession(sessionId: string): void {
    for (const info of this.list(sessionId)) this.kill(info.id);
  }

  /** Forgets a deleted session's terminals, killing any still running. */
  forgetSession(sessionId: string): void {
    for (const info of this.list(sessionId)) {
      this.kill(info.id);
      this.#terminals.delete(info.id);
    }
  }

  killAll(): void {
    for (const id of this.#terminals.keys()) this.kill(id);
  }

  /**
   * Kills every terminal and waits until they are gone. On Windows node-pty closes a terminal
   * asynchronously, so exiting right after `kill` can leave the shell running. A process still
   * there after `timeoutMs` is ended by the PID node-pty started.
   */
  async closeAll(timeoutMs = 4_000): Promise<void> {
    const running = [...this.#terminals.values()].filter((terminal) => terminal.info.status === "running");
    for (const terminal of running) this.kill(terminal.info.id);
    const settled = Promise.all(running.map((terminal) => terminal.exited));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([settled, new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)))]);
    clearTimeout(timer);
    for (const terminal of running) {
      if (terminal.info.status !== "running") continue;
      try {
        process.kill(terminal.info.pid);
      } catch {
        // Already gone.
      }
    }
  }
}
