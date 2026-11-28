import { diffTexts, type FledgeEvent } from "@fledge/core";

import { LogBuilder } from "./logBuilder.ts";
import { REFUND_WORKSPACE } from "./sampleFiles.ts";

/** The Claude Code terminal mock mode opens in the refund session; its events carry this id. */
export const REFUND_CLAUDE_TERMINAL = "3f1e7c2a-claude";
const term = { terminalId: REFUND_CLAUDE_TERMINAL };
/** The shell tab the candidate ran tests and a commit in; it has since closed. */
const REFUND_SHELL_TERMINAL = "51c0aa7e-shell";

/** The recording session's history so far: about 37 events over the last 22 minutes. */
export function refundScenario(sessionId: string, startMs: number): LogBuilder {
  const log = new LogBuilder(sessionId, startMs);
  const claude = "claude";
  const { before, after } = REFUND_WORKSPACE;
  let t = 0;
  const at = (seconds: number) => (t += seconds);

  const prompt = (text: string, when: number) => {
    t = when;
    log.push("prompt.submitted", "user", claude, { itemId: null, text, chars: text.length, intent: "prompt", ...term }, t);
  };
  const agent = (text: string) => log.push("agent.response", "agent", claude, { itemId: null, text, chars: text.length, phase: null, ...term }, at(12));
  const read = (path: string) => {
    log.push("tool.call", "agent", claude, { itemId: null, tool: "Read", kind: "other", input: { file_path: path }, ...term }, at(4));
    log.push("tool.result", "agent", claude, { itemId: null, tool: "Read", status: "ok", durationMs: 90, output: `(${path})`, ...term }, at(1));
  };
  const edit = (path: string, from: string | null, to: string, actor: "agent" | "human" = "agent") => {
    const { diff, additions, deletions } = diffTexts(path, from, to);
    log.push("file.edit", actor === "agent" ? "agent" : "user", actor === "agent" ? claude : null, { itemId: null, path, additions, deletions, diff, actor, ...(actor === "agent" ? term : {}) }, at(6));
  };
  const tests = (passed: number, failed: number) => {
    log.push(
      "test.run",
      "agent",
      claude,
      { itemId: null, command: "pytest -q", passed, failed, ok: failed === 0, runner: "pytest", origin: "agent", ...term },
      at(10),
    );
  };

  log.push(
    "session.start",
    "system",
    null,
    { title: "Add a refund endpoint", workspaceRoot: REFUND_WORKSPACE.root, provider: claude, model: null, task: null, headSha: "a81c03f" },
    0,
  );
  prompt("Explain how payments are stored and where refunds should hook in.", 72);
  read("models/payment.py");
  read("api/payments.py");
  read("tests/test_payments.py");
  log.push("tool.call", "agent", claude, { itemId: null, tool: "Grep", kind: "search", input: { pattern: "refund" }, ...term }, at(4));
  log.push("tool.result", "agent", claude, { itemId: null, tool: "Grep", status: "ok", durationMs: 40, output: "models/payment.py:22", ...term }, at(1));
  agent("Payments live in models/payment.py with amount_minor and refunded_minor. A new api/refunds.py router is the natural place for the endpoint.");

  prompt("Add POST /refunds in api/refunds.py; reuse Payment.refund and add tests in tests/test_refunds.py.", 408);
  const firstRefunds = after["api/refunds.py"].replace(
    "    remaining = payment.amount_minor - payment.refunded_minor\n    if amount_minor > remaining:",
    "    if amount_minor > payment.amount_minor:",
  );
  edit("api/refunds.py", null, firstRefunds);
  edit("tests/test_refunds.py", null, after["tests/test_refunds.py"].split("\n\ndef test_partial")[0] + "\n");
  tests(2, 1);
  agent("One test fails: refunds above the remaining amount are accepted.");

  prompt("The check must use what is left to refund: amount_minor minus refunded_minor.", 760);
  read("api/refunds.py");
  edit("api/refunds.py", firstRefunds, after["api/refunds.py"]);
  tests(3, 0);
  agent("The refund check now uses the remaining refundable amount. All 3 tests pass.");

  prompt("Also stop double captures in api/payments.py and add a helper for the remaining amount.", 1010);
  read("api/payments.py");
  edit("api/payments.py", before["api/payments.py"], after["api/payments.py"]);
  agent("Capturing twice now returns 409, and remaining_refundable() is available.");

  t = 1180;
  edit("tests/test_refunds.py", after["tests/test_refunds.py"].split("\n\ndef test_partial")[0] + "\n", after["tests/test_refunds.py"], "human");
  // Typed by the candidate in a shell tab, recorded the way the server records shell commands.
  const shell = { terminalId: REFUND_SHELL_TERMINAL };
  log.push("command.run", "user", null, { itemId: null, command: "pytest -q", exitCode: 0, failed: false, durationMs: 840, output: "4 passed in 0.42s", ...shell }, at(20));
  log.push("test.run", "user", null, { itemId: null, command: "pytest -q", passed: 4, failed: 0, ok: true, runner: "pytest", origin: "user", ...shell }, at(1));
  log.push("command.run", "user", null, { itemId: null, command: 'git commit -am "Partial refunds"', exitCode: 0, failed: false, durationMs: 210, output: "[feature/refunds 2c9e41d] Partial refunds", ...shell }, at(30));
  log.push("git.commit", "user", null, { sha: "2c9e41d7f0", message: "Partial refunds", filesChanged: 3, origin: "user", ...shell }, at(1));

  prompt("Now only the payment's owner may refund. Look at api/auth.py first, then run the refund tests.", 1290);
  read("api/auth.py");
  // Left unanswered on purpose: the Claude tab shows "Needs your answer" in mock mode.
  log.push("tool.call", "agent", claude, { itemId: null, tool: "Bash", kind: "approval", input: { command: "pytest -q tests/test_refunds.py" }, ...term }, at(9));
  return log;
}

const DIM = "\x1b[90m";
const BOLD = "\x1b[1m";
const AGENT = "\x1b[35m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const RESET = "\x1b[0m";

const BOX = 46;
const visible = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "").length;

/** Claude Code's permission prompt, drawn in the warning colour and padded to one width. */
function permissionBox(lines: ReadonlyArray<string>): string[] {
  const rule = "─".repeat(BOX + 2);
  return [
    `${YELLOW}╭${rule}╮${RESET}`,
    ...lines.map((line) => `${YELLOW}│${RESET} ${line}${" ".repeat(BOX - visible(line))} ${YELLOW}│${RESET}`),
    `${YELLOW}╰${rule}╯${RESET}`,
  ];
}

/** What the open Claude Code terminal shows for the refund session, ending on a permission prompt. */
export const REFUND_CLAUDE_SCREEN = [
  `${DIM}> ${RESET}Add POST /refunds in api/refunds.py; reuse`,
  "  Payment.refund and add tests in tests/test_refunds.py.",
  "",
  `${AGENT}●${RESET} ${BOLD}Write${RESET}(api/refunds.py)`,
  `${DIM}  ⎿  Wrote 24 lines${RESET}`,
  `${AGENT}●${RESET} ${BOLD}Write${RESET}(tests/test_refunds.py)`,
  `${DIM}  ⎿  Wrote 31 lines${RESET}`,
  `${AGENT}●${RESET} ${BOLD}Bash${RESET}(pytest -q)`,
  `${DIM}  ⎿  ${RESET}${GREEN}2 passed${RESET}, ${RED}1 failed${RESET} in 0.47s`,
  "",
  "● One test fails: refunds above the remaining amount",
  "  are accepted.",
  "",
  `${DIM}> ${RESET}The check must use what is left to refund:`,
  "  amount_minor minus refunded_minor.",
  "",
  `${AGENT}●${RESET} ${BOLD}Update${RESET}(api/refunds.py)`,
  `${DIM}  ⎿  Updated api/refunds.py: 2 additions, 1 removal${RESET}`,
  `${AGENT}●${RESET} ${BOLD}Bash${RESET}(pytest -q)`,
  `${DIM}  ⎿  ${RESET}${GREEN}3 passed${RESET} in 0.41s`,
  "",
  "● The check now uses the remaining amount. All 3 pass.",
  "",
  `${DIM}> ${RESET}Now only the payment's owner may refund. Look`,
  "  at api/auth.py first, then run the refund tests.",
  "",
  `${AGENT}●${RESET} ${BOLD}Read${RESET}(api/auth.py)`,
  `${DIM}  ⎿  Read 38 lines${RESET}`,
  "",
  ...permissionBox([
    `${BOLD}Bash command${RESET}`,
    "  pytest -q tests/test_refunds.py",
    `  ${DIM}Run the refund tests${RESET}`,
    "",
    "Do you want to proceed?",
    `${BOLD}❯ 1. Yes${RESET}`,
    "  2. Yes, and don't ask again for pytest",
    "  3. No, and tell Claude what to do instead",
  ]),
  `${DIM}  Type 1 and press Enter to approve.${RESET} `,
].join("\r\n");