import { randomUUID } from "node:crypto";

import type { TerminalInfo, TerminalKind, TerminalServerMessage } from "@fledge/core";
import { spawn as spawnPty, type IPty } from "node-pty";

import { childEnv } from "./config.ts";

const SCROLLBACK_CHARS = 256 * 1024;

interface Terminal {
  info: TerminalInfo;
  readonly pty: IPty;
  scrollback: string;
  readonly listeners: Set<(message: TerminalServerMessage) => void>;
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
}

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
      env: childEnv({ TERM: "xterm-256color", COLORTERM: "truecolor" }),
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
      },
      pty,
      scrollback: "",
      listeners: new Set(),
    };
    this.#terminals.set(terminal.info.id, terminal);
    pty.onData((data) => {
      terminal.scrollback = (terminal.scrollback + data).slice(-SCROLLBACK_CHARS);
      for (const listener of terminal.listeners) listener({ type: "output", data });
    });
    pty.onExit(({ exitCode, signal }) => {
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

  killAll(): void {
    for (const id of this.#terminals.keys()) this.kill(id);
  }
}
