import { diffTexts, type FledgeEvent } from "@fledge/core";

import { LogBuilder } from "./logBuilder.ts";

// A finished 52 minute session of about 200 events: exploring, a caught agent mistake, a stretch
// of accepting changes without checking, a hand-written test, and a commit at the end.

const CART_V1 = `export function cartTotal(items) {
  let total = 0;
  for (const item of items) total += item.price * item.quantity;
  return Math.round(total * 100) / 100;
}
`;
const CART_V2 = `export function cartTotal(items) {
  let total = 0;
  for (const item of items) total += item.price * item.quantity;
  return Number(total.toFixed(2));
}
`;
const CART_V3 = `export function cartTotal(items) {
  let totalCents = 0;
  for (const item of items) totalCents += item.priceCents * item.quantity;
  return totalCents;
}
`;
const CART_V4 = `import { applyDiscount } from "./discounts.js";

export function cartTotal(items, code = null) {
  let totalCents = 0;
  for (const item of items) totalCents += item.priceCents * item.quantity;
  return code === null ? totalCents : applyDiscount(totalCents, code);
}
`;
const DISCOUNTS_V1 = `const CODES = { SPRING10: 0.1, WELCOME5: 0.05 };

export function applyDiscount(totalCents, code) {
  const rate = CODES[code];
  if (rate === undefined) throw new Error(\`Unknown code \${code}\`);
  return Math.round(totalCents * (1 - rate));
}
`;
const DISCOUNTS_V2 = `const CODES = { SPRING10: 0.1, WELCOME5: 0.05 };

export function applyDiscount(totalCents, code) {
  const rate = CODES[code.toUpperCase()];
  if (rate === undefined) throw new Error(\`Unknown code \${code}\`);
  return Math.max(0, Math.round(totalCents * (1 - rate)));
}
`;
const TEST_V1 = `import test from "node:test";
import assert from "node:assert";
import { cartTotal } from "../src/cart.js";

test("sums items in cents", () => {
  assert.equal(cartTotal([{ priceCents: 1999, quantity: 3 }]), 5997);
});
`;
const TEST_V2 = `${TEST_V1}
test("applies a discount code in any case", () => {
  assert.equal(cartTotal([{ priceCents: 1000, quantity: 1 }], "spring10"), 900);
});

test("never goes below zero", () => {
  assert.equal(cartTotal([{ priceCents: 1, quantity: 1 }], "SPRING10"), 1);
});
`;

const PROMPTS = {
  explore: "Explain how cart totals are computed today and where rounding happens. Do not change anything yet.",
  fix: "Fix the rounding bug in src/cart.js: totals like 3 x 19.99 come out as 59.96999. Keep the public function name.",
  cents: "That still uses floats. Prices are stored in cents (priceCents); sum integers and return cents, no toFixed.",
  discount: "Add discount codes: SPRING10 is 10% off and WELCOME5 is 5% off. Put them in src/discounts.js and let cartTotal take an optional code.",
  lowercase: "Codes should work in any case, and a total can never go negative.",
  lint: "Lint is failing on the new file, please fix the warnings.",
  review: "Walk me through the diff for discounts.js before we commit. Anything risky?",
  commit: "Commit this with a clear message.",
};

export function cartScenario(sessionId: string, startMs: number): FledgeEvent[] {
  const log = new LogBuilder(sessionId, startMs);
  const claude = "claude";
  let t = 0;
  const step = (seconds: number) => (t += seconds);
  const agent = (text: string) => log.push("agent.response", "agent", claude, { itemId: null, text, chars: text.length, phase: null }, step(14));
  const prompt = (text: string, at: number) => {
    t = at;
    log.push("prompt.submitted", "user", claude, { itemId: null, text, chars: text.length, intent: "prompt" }, t);
  };
  const tool = (name: string, kind: string, input: Record<string, string>, output: string) => {
    log.push("tool.call", "agent", claude, { itemId: null, tool: name, kind, input }, step(4));
    log.push("tool.result", "agent", claude, { itemId: null, tool: name, status: "ok", durationMs: 180, output }, step(2));
  };
  const edit = (path: string, before: string | null, after: string, actor: "agent" | "human" = "agent") => {
    const { diff, additions, deletions } = diffTexts(path, before, after);
    if (actor === "agent") {
      log.push("tool.call", "agent", claude, { itemId: null, tool: before === null ? "Write" : "Edit", kind: "other", input: { file_path: path } }, step(5));
    }
    log.push("file.edit", actor === "agent" ? "agent" : "user", actor === "agent" ? claude : null, { itemId: null, path, additions, deletions, diff, actor }, step(2));
  };
  const command = (text: string, output: string, exitCode = 0, source: "agent" | "user" = "agent") =>
    log.push(
      "command.run",
      source,
      source === "agent" ? claude : null,
      { itemId: null, command: text, exitCode, failed: exitCode !== 0, durationMs: 900, output },
      step(8),
    );
  const tests = (passed: number, failed: number, origin: "agent" | "app" = "agent") => {
    if (origin === "agent") command("node --test", `# pass ${passed}\n# fail ${failed}\n`, failed > 0 ? 1 : 0);
    log.push(
      "test.run",
      origin === "agent" ? "agent" : "system",
      origin === "agent" ? claude : null,
      { itemId: null, command: "node --test", passed, failed, ok: failed === 0, runner: "node:test", origin },
      step(3),
    );
  };
  const reads = (paths: ReadonlyArray<string>) => paths.forEach((path) => tool("Read", "other", { file_path: path }, `(${path}, 40 lines)`));

  log.push(
    "session.start",
    "system",
    null,
    {
      title: "Fix cart total rounding",
      workspaceRoot: "C:\\Users\\you\\code\\shop-cart",
      provider: claude,
      model: null,
      task: { id: "cart-rounding", title: "Fix cart total rounding", instructions: "Totals drift by a cent.", checklist: [], testCommand: "node --test", timeLimitMinutes: 60 },
      headSha: "4b1f0c2e9d",
    },
    0,
  );

  prompt(PROMPTS.explore, 70);
  tool("Grep", "search", { pattern: "cartTotal" }, "src/cart.js, src/checkout.js, test/cart.test.js");
  reads(["src/cart.js", "src/checkout.js", "test/cart.test.js", "package.json"]);
  tool("Grep", "search", { pattern: "toFixed|Math.round" }, "src/cart.js:4");
  agent("Totals are summed as floats in cartTotal and rounded at the end with Math.round(total * 100) / 100, which still leaves binary float error in some sums.");
  agent("checkout.js formats the result for display, so the bug starts in cart.js.");
  tests(1, 0, "app");

  tool("TodoWrite", "plan", { description: "Plan: reproduce, fix rounding in cartTotal, add a test" }, "Plan saved");
  prompt(PROMPTS.fix, 408);
  reads(["src/cart.js"]);
  edit("src/cart.js", CART_V1, CART_V2);
  agent("I replaced the rounding with toFixed(2) so the total is exact to the cent.");
  tests(1, 2);
  agent("Two tests fail: totals with three items are off by one cent.");

  prompt(PROMPTS.cents, 760);
  reads(["src/cart.js", "test/cart.test.js"]);
  edit("src/cart.js", CART_V2, CART_V3);
  edit("test/cart.test.js", "", TEST_V1);
  agent("cartTotal now sums integer cents and returns cents. I updated the test to match.");
  tests(3, 0);
  agent("All 3 tests pass.");

  prompt(PROMPTS.discount, 1080);
  tool("Glob", "search", { pattern: "src/**/*.js" }, "src/cart.js, src/checkout.js");
  edit("src/discounts.js", null, DISCOUNTS_V1);
  edit("src/cart.js", CART_V3, CART_V4);
  log.push("tool.call", "agent", claude, { itemId: null, tool: "Edit", kind: "approval", input: { file_path: "src/checkout.js" } }, step(4));
  log.push("tool.result", "agent", claude, { itemId: null, tool: "Edit", status: "ok", durationMs: 1200, output: "Updated", approval: { decision: "approved", latencyMs: 1200 } }, step(2));
  agent("Discount codes are in src/discounts.js and cartTotal accepts an optional code.");

  prompt(PROMPTS.lowercase, 1500);
  edit("src/discounts.js", DISCOUNTS_V1, DISCOUNTS_V2);
  agent("Codes are now case-insensitive and the result is clamped at zero.");

  prompt(PROMPTS.lint, 1875);
  command("npx eslint src", "src/discounts.js\n  4:9  warning  'rate' is assigned a value but never used\n\n1 problem (0 errors, 1 warning)", 1);
  reads(["src/discounts.js", ".eslintrc.json"]);
  edit("src/discounts.js", DISCOUNTS_V2, DISCOUNTS_V2.replace("const CODES = {", "const CODES = Object.freeze({").replace("WELCOME5: 0.05 };", "WELCOME5: 0.05 });"));
  command("npx eslint src", "", 0);
  agent("Lint is clean.");
  tests(3, 0, "app");

  t = 2280;
  edit("test/cart.test.js", TEST_V1, TEST_V2, "human");
  tests(5, 0, "app");

  prompt(PROMPTS.review, 2520);
  for (let round = 0; round < 6; round += 1) {
    reads(["src/discounts.js", "src/cart.js", "test/cart.test.js"]);
    agent(
      [
        "applyDiscount rounds after applying the rate, so 10% of an odd cent amount rounds half up.",
        "Unknown codes throw, and checkout.js does not catch that yet.",
        "The CODES table is module level; tests cannot add codes without editing it.",
        "cartTotal still accepts any string as a code; null means no discount.",
        "Everything is in integer cents now, so the display layer must divide by 100.",
        "I would add a test for an unknown code before committing.",
      ][round]!,
    );
    tool("Grep", "search", { pattern: "cartTotal(" }, "src/checkout.js:12");
  }
  // Quiet reading and searching fills out the log, as it does in real sessions.
  const files = ["src/checkout.js", "src/cart.js", "src/discounts.js", "README.md"];
  while (log.events.length < 190) reads([files[log.events.length % files.length]!]);
  step(40);
  edit(
    "test/cart.test.js",
    TEST_V2,
    `${TEST_V2}\ntest("rejects an unknown code", () => {\n  assert.throws(() => cartTotal([{ priceCents: 100, quantity: 1 }], "NOPE"));\n});\n`,
    "human",
  );
  tests(6, 0, "app");

  prompt(PROMPTS.commit, t + 60);
  command("git add -A", "");
  command("git commit -m \"Sum cart totals in cents and add discount codes\"", "[main 9c4e1a7] Sum cart totals in cents and add discount codes\n 4 files changed, 41 insertions(+), 6 deletions(-)");
  log.push("git.commit", "agent", claude, { sha: "9c4e1a7f3b2d", message: "Sum cart totals in cents and add discount codes", filesChanged: 4, origin: "agent" }, step(2));
  agent("Committed as 9c4e1a7.");

  log.push("session.end", "system", null, { reason: "user" }, t + 40);
  return log.events;
}
