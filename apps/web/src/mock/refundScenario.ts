import { diffTexts, type FledgeEvent } from "@fledge/core";

import { LogBuilder } from "./logBuilder.ts";
import { REFUND_WORKSPACE } from "./sampleFiles.ts";

/** The recording session's history so far: about 37 events over the last 22 minutes. */
export function refundScenario(sessionId: string, startMs: number): LogBuilder {
  const log = new LogBuilder(sessionId, startMs);
  const claude = "claude";
  const { before, after } = REFUND_WORKSPACE;
  let t = 0;
  const at = (seconds: number) => (t += seconds);

  const prompt = (text: string, when: number) => {
    t = when;
    log.push("prompt.submitted", "user", claude, { itemId: null, text, chars: text.length, intent: "prompt" }, t);
  };
  const agent = (text: string) => log.push("agent.response", "agent", claude, { itemId: null, text, chars: text.length, phase: null }, at(12));
  const read = (path: string) => {
    log.push("tool.call", "agent", claude, { itemId: null, tool: "Read", kind: "other", input: { file_path: path } }, at(4));
    log.push("tool.result", "agent", claude, { itemId: null, tool: "Read", status: "ok", durationMs: 90, output: `(${path})` }, at(1));
  };
  const edit = (path: string, from: string | null, to: string, actor: "agent" | "human" = "agent") => {
    const { diff, additions, deletions } = diffTexts(path, from, to);
    log.push("file.edit", actor === "agent" ? "agent" : "user", actor === "agent" ? claude : null, { itemId: null, path, additions, deletions, diff, actor }, at(6));
  };
  const tests = (passed: number, failed: number) => {
    log.push(
      "test.run",
      "agent",
      claude,
      { itemId: null, command: "pytest -q", passed, failed, ok: failed === 0, runner: "pytest", origin: "agent" },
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
  log.push("tool.call", "agent", claude, { itemId: null, tool: "Grep", kind: "search", input: { pattern: "refund" } }, at(4));
  log.push("tool.result", "agent", claude, { itemId: null, tool: "Grep", status: "ok", durationMs: 40, output: "models/payment.py:22" }, at(1));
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
  log.push("command.run", "user", null, { itemId: null, command: "pytest -q", exitCode: 0, failed: false, durationMs: 840, output: "4 passed in 0.42s" }, at(20));
  log.push("test.run", "system", null, { itemId: null, command: "pytest -q", passed: 4, failed: 0, ok: true, runner: "pytest", origin: "app" }, at(1));

  prompt("Now only the payment's owner may refund. Look at api/auth.py first.", 1290);
  read("api/auth.py");
  agent("I'll read the caller from current_user_id() and compare it with payment.owner_id.");
  return log;
}
