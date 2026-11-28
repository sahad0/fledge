import { diffTexts, type CommandCapture, type TerminalInfo, type TerminalKind, type TerminalServerMessage } from "@fledge/core";

import type { MockStore } from "./store.ts";

const DIM = "\x1b[90m";
const GREEN = "\x1b[32m";
const CYAN = "\x1b[36m";
const RESET = "\x1b[0m";

export interface MockHistory {
  /** What the screen already shows. */
  readonly screen: string;
  /** The tool a pending permission prompt asks about, or null. */
  readonly awaiting: string | null;
}

const LABELS: Record<TerminalKind, string> = { claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI", shell: "Plain shell" };

/**
 * A pretend terminal: echoes typing, answers a few shell commands, and in agent terminals turns
 * each line into a recorded prompt followed by a small agent edit, so the live views have
 * something to react to.
 */
export class MockTerminal {
  info: TerminalInfo;
  readonly #store: MockStore;
  #screen = "";
  #line = "";
  #send: ((message: TerminalServerMessage) => void) | null = null;
  /** The agent is waiting on a permission prompt; the next line typed answers it. */
  #awaiting: string | null = null;

  constructor(
    store: MockStore,
    sessionId: string,
    kind: TerminalKind,
    id: string,
    count: number,
    history?: MockHistory,
    capture: CommandCapture = "active",
  ) {
    this.#store = store;
    this.info = {
      commandCapture: kind === "shell" ? capture : null,
      id,
      sessionId,
      kind,
      title: count > 1 ? `${LABELS[kind]} ${count}` : LABELS[kind],
      pid: 4000 + Math.floor(Math.random() * 5000),
      cols: 80,
      rows: 24,
      status: "running",
      exitCode: null,
      createdAt: new Date().toISOString(),
    };
    if (history !== undefined) {
      this.#write(history.screen);
      this.#awaiting = history.awaiting;
      if (this.#awaiting === null) this.#prompt();
      return;
    }
    this.#write(
      kind === "shell"
        ? `${DIM}Mock shell. Try ls, pytest, git status, git commit or exit.${RESET}\r\n`
        : `${GREEN}●${RESET} ${LABELS[kind]} (mock)\r\n${DIM}  Type a prompt and press Enter. Fledge records it, and the agent makes a small edit.${RESET}\r\n\r\n`,
    );
    this.#prompt();
  }

  get #prefix() {
    return this.info.kind === "shell" ? `${CYAN}payments-api${RESET} $ ` : `${GREEN}>${RESET} `;
  }

  attach(send: (message: TerminalServerMessage) => void): void {
    this.#send = send;
    send({ type: "snapshot", data: this.#screen, terminal: this.info });
  }

  detach(): void {
    this.#send = null;
  }

  kill(): void {
    if (this.info.status === "exited") return;
    this.info = { ...this.info, status: "exited", exitCode: 0 };
    this.#send?.({ type: "exit", exitCode: 0, signal: null });
  }

  input(data: string): void {
    if (this.info.status === "exited") return;
    for (const char of data) {
      if (char === "\r") {
        const line = this.#line.trim();
        this.#line = "";
        this.#write("\r\n");
        this.#run(line);
      } else if (char === "\x7f") {
        if (this.#line.length > 0) {
          this.#line = this.#line.slice(0, -1);
          this.#write("\b \b");
        }
      } else if (char === "\x03") {
        this.#line = "";
        this.#write("^C\r\n");
        this.#prompt();
      } else if (char >= " ") {
        this.#line += char;
        this.#write(char);
      }
    }
  }

  #write(text: string): void {
    this.#screen = (this.#screen + text).slice(-64_000);
    this.#send?.({ type: "output", data: text });
  }

  #prompt(): void {
    this.#write(this.#prefix);
  }

  #run(line: string): void {
    if (line === "") return this.#prompt();
    if (this.info.kind === "shell") return this.#shell(line);
    if (this.#awaiting !== null) return this.#answer(line);
    const session = this.info.sessionId;
    const terminalId = this.info.id;
    this.#store.append(session, "prompt.submitted", "user", this.info.kind, { itemId: null, text: line, chars: line.length, intent: "prompt", terminalId });
    this.#write(`\r\n${DIM}● Thinking…${RESET}\r\n`);
    setTimeout(() => {
      this.#write(`\r\n● I'll add a note about the owner check to api/refunds.py.\r\n\r\n`);
      this.#agentEdit();
      this.#write(`${DIM}● Edit(api/refunds.py)\r\n  ⎿ Updated with 1 addition${RESET}\r\n\r\n`);
      this.#store.append(session, "agent.response", "agent", this.info.kind, { itemId: null, text: "Added a note about the owner check.", chars: 35, phase: "final", terminalId });
      this.#prompt();
    }, 1200);
  }

  /** Answers the pending permission prompt: "1" or "y" approves, anything else denies. */
  #answer(line: string): void {
    const tool = this.#awaiting ?? "Bash";
    this.#awaiting = null;
    const session = this.info.sessionId;
    const terminalId = this.info.id;
    const approved = line === "1" || line.toLowerCase().startsWith("y");
    if (!approved) {
      this.#write(`${DIM}  ⎿ Denied. Tell Claude what to do instead.${RESET}\r\n\r\n`);
      this.#store.append(session, "agent.response", "agent", this.info.kind, { itemId: null, text: "Understood, I will not run it.", chars: 29, phase: "final", terminalId });
      return this.#prompt();
    }
    this.#store.append(session, "tool.result", "agent", this.info.kind, {
      itemId: null,
      tool,
      status: "completed",
      durationMs: 820,
      output: "5 passed, 1 failed",
      approval: { decision: "approved", latencyMs: 41_000 },
      terminalId,
    });
    this.#store.append(session, "test.run", "agent", this.info.kind, { itemId: null, command: "pytest -q tests/test_refunds.py", passed: 5, failed: 1, ok: false, runner: "pytest", origin: "agent", terminalId });
    this.#write(`  ⎿ ${GREEN}5 passed${RESET}, \x1b[31m1 failed${RESET} in 0.52s\r\n\r\n● The owner check is missing, so test_only_owner_can_refund fails. Shall I add it?\r\n\r\n`);
    this.#store.append(session, "agent.response", "agent", this.info.kind, { itemId: null, text: "The owner check is missing, so test_only_owner_can_refund fails.", chars: 63, phase: "final", terminalId });
    this.#prompt();
  }

  #agentEdit(): void {
    const mock = this.#store.sessions.get(this.info.sessionId);
    if (mock === undefined) return;
    const path = "api/refunds.py";
    const before = mock.files[path] ?? "";
    const after = `${before}# Checked by the agent at ${new Date().toLocaleTimeString()}\n`;
    mock.files[path] = after;
    const { diff, additions, deletions } = diffTexts(path, before, after);
    mock.changedBy.set(path, [...(mock.changedBy.get(path) ?? []), "agent"]);
    const event = this.#store.append(this.info.sessionId, "file.edit", "agent", this.info.kind, { itemId: null, path, additions, deletions, diff, actor: "agent", terminalId: this.info.id });
    mock.lastChanged.set(path, event.ts);
  }

  #shell(line: string): void {
    const mock = this.#store.sessions.get(this.info.sessionId);
    const [command] = line.split(/\s+/);
    let output: string;
    let exitCode = 0;
    if (command === "exit") {
      this.kill();
      return;
    } else if (command === "ls" || command === "dir") {
      output = Object.keys(mock?.files ?? {}).sort().join("\r\n");
    } else if (command === "git" && line.includes("status")) {
      output = "On branch main\r\nChanges not staged for commit:\r\n  modified:   api/payments.py\r\n\r\nUntracked files:\r\n  api/refunds.py\r\n  tests/test_refunds.py";
    } else if (command === "git" && line.includes("commit")) {
      output = "[main 5e1d2c3] Add the owner check\r\n 1 file changed, 4 insertions(+)";
    } else if (command === "pytest") {
      output = `${GREEN}....${RESET}\r\n4 passed in 0.41s`;
    } else {
      output = `mock shell: "${command}" is not run in mock mode`;
      exitCode = 127;
    }
    this.#write(`${output}\r\n`);
    // Like the server: a shell tab that could not be integrated records no commands at all.
    if (this.info.commandCapture === "active") {
      const session = this.info.sessionId;
      const terminalId = this.info.id;
      this.#store.append(session, "command.run", "user", null, {
        itemId: null,
        command: line,
        exitCode,
        failed: exitCode !== 0,
        durationMs: 120,
        output: output.replaceAll("\r\n", "\n"),
        terminalId,
      });
      if (command === "pytest") {
        this.#store.append(session, "test.run", "user", null, { itemId: null, command: line, passed: 4, failed: 0, ok: true, runner: "pytest", origin: "user", terminalId });
      }
      if (command === "git" && line.includes("commit")) {
        this.#store.append(session, "git.commit", "user", null, { sha: "5e1d2c3a9b", message: "Add the owner check", filesChanged: 1, origin: "user", terminalId });
      }
    }
    this.#prompt();
  }
}
