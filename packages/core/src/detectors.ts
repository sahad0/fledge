// Recognizes test runs and git commits in shell commands an agent ran. Commands arrive as the
// agent reports them: sometimes wrapped in `bash -lc '...'`, often chained with `cd x && ...`.

const SHELL_WRAPPER =
  /^\s*(?:\S*[\\/])?(?:bash|zsh|sh|pwsh|powershell)(?:\.exe)?\s+(?:-{1,2}[A-Za-z]+\s+)*(["'])([\s\S]*)\1\s*$/i;

const unwrapShell = (command: string): string => {
  const match = SHELL_WRAPPER.exec(command);
  return match?.[2] === undefined ? command : unwrapShell(match[2]);
};

/** The simple commands of a command line, with env assignments and subshell parens removed. */
const commandSegments = (command: string): ReadonlyArray<string> =>
  unwrapShell(command)
    .split(/&&|\|\||;|\||\r?\n/)
    .map((segment) =>
      segment
        .trim()
        .replace(/^[({\s]+|[)}\s]+$/g, "")
        .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, "")
        .replace(/^(?:time|exec)\s+/, "")
        // Windows package-manager shims: `npm.cmd test` runs the same as `npm test`.
        .replace(/^(npm|npx|pnpm|yarn|node)\.(?:cmd|exe|ps1)\b/i, "$1"),
    )
    .filter((segment) => segment.length > 0);

// Order matters: the first runner whose pattern matches a segment names the run.
const TEST_RUNNERS: ReadonlyArray<readonly [string, RegExp]> = [
  ["vitest", /^(?:(?:npx|bunx|pnpm\s+(?:exec|dlx)|pnpm|yarn)\s+)?(?:vp\s+test|vitest)\b/],
  ["jest", /^(?:(?:npx|bunx|pnpm\s+(?:exec|dlx)|pnpm|yarn)\s+)?jest\b/],
  ["node", /^node\s+(?:\S+\s+)*--test\b/],
  ["pytest", /^(?:(?:uv|poetry|pipenv)\s+run\s+)?(?:python[\d.]*\s+-m\s+)?pytest\b/],
  ["go", /^go\s+test\b/],
  ["cargo", /^cargo\s+(?:test|nextest)\b/],
  ["dotnet", /^dotnet\s+test\b/],
  ["bun", /^bun\s+test\b/],
  ["npm", /^npm\s+(?:run\s+|run-script\s+)?t(?:est)?\b/],
  ["pnpm", /^pnpm\s+(?:run\s+)?test\b/],
  ["yarn", /^yarn\s+(?:run\s+)?test\b/],
  ["bun", /^bun\s+run\s+test\b/],
];

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn"]);

const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");
export const stripAnsi = (text: string): string => text.replace(ANSI_ESCAPE, "");

export interface DetectedTestRun {
  readonly runner: string;
  readonly passed: number | null;
  readonly failed: number | null;
}

const lastMatch = (output: string, pattern: RegExp): RegExpExecArray | null => {
  let last: RegExpExecArray | null = null;
  for (const match of output.matchAll(pattern)) last = match;
  return last;
};

const countIn = (text: string, pattern: RegExp): number | null => {
  const match = pattern.exec(text);
  return match?.[1] === undefined ? null : Number(match[1]);
};

const sumMatches = (output: string, pattern: RegExp): number | null => {
  let total: number | null = null;
  for (const match of output.matchAll(pattern)) total = (total ?? 0) + Number(match[1]);
  return total;
};

type Counts = { readonly passed: number | null; readonly failed: number | null };

// Each parser reads the summary its runner prints last; null counts mean "not found".
const COUNT_PARSERS: Record<string, (output: string) => Counts | null> = {
  vitest: (output) => {
    const line = lastMatch(output, /^\s*Tests\s+(.+)$/gm)?.[1];
    if (line === undefined) return null;
    return { passed: countIn(line, /(\d+) passed/), failed: countIn(line, /(\d+) failed/) };
  },
  jest: (output) => {
    const line = lastMatch(output, /^Tests:\s+(.+)$/gm)?.[1];
    if (line === undefined) return null;
    return { passed: countIn(line, /(\d+) passed/), failed: countIn(line, /(\d+) failed/) };
  },
  // `node --test` prints `ℹ pass 3` with the spec reporter and `# pass 3` with TAP.
  node: (output) => {
    const passed = lastMatch(output, /^\s*(?:ℹ|#)\s*pass (\d+)\s*$/gm)?.[1];
    const failed = lastMatch(output, /^\s*(?:ℹ|#)\s*fail (\d+)\s*$/gm)?.[1];
    if (passed === undefined && failed === undefined) return null;
    return {
      passed: passed === undefined ? null : Number(passed),
      failed: failed === undefined ? null : Number(failed),
    };
  },
  pytest: (output) => {
    const line = lastMatch(output, /^=+ (.*\b(?:passed|failed|error|errors)\b.*) =+$/gm)?.[1];
    if (line === undefined) return null;
    const failed = countIn(line, /(\d+) failed/);
    const errors = countIn(line, /(\d+) errors?/);
    return {
      passed: countIn(line, /(\d+) passed/),
      failed: failed === null && errors === null ? null : (failed ?? 0) + (errors ?? 0),
    };
  },
  go: (output) => {
    const passed = (output.match(/^\s*--- PASS:/gm) ?? []).length;
    const failed = (output.match(/^\s*--- FAIL:/gm) ?? []).length;
    return passed + failed === 0 ? null : { passed, failed };
  },
  cargo: (output) => {
    const passed = sumMatches(output, /test result: \w+\. (\d+) passed/g);
    if (passed === null) return null;
    return { passed, failed: sumMatches(output, /test result: \w+\. \d+ passed; (\d+) failed/g) };
  },
  dotnet: (output) => {
    const line = lastMatch(output, /(?:Failed|Passed)!\s+-\s+(Failed:.*)$/gm)?.[1];
    if (line !== undefined) {
      return { passed: countIn(line, /Passed:\s+(\d+)/), failed: countIn(line, /Failed:\s+(\d+)/) };
    }
    const total = lastMatch(output, /^\s*Passed:\s+(\d+)[\s\S]*?^\s*Failed:\s+(\d+)/gm);
    return total === null ? null : { passed: Number(total[1]), failed: Number(total[2]) };
  },
  bun: (output) => {
    const passed = countIn(output, /^\s*(\d+) pass\b/m);
    const failed = countIn(output, /^\s*(\d+) fail\b/m);
    return passed === null && failed === null ? null : { passed, failed };
  },
};

/** `npm test` and friends run some other runner; its summary says which. */
const inferRunner = (output: string): string | null => {
  if (/^\s*Test Files\s+/m.test(output)) return "vitest";
  if (/^Tests:\s+/m.test(output)) return "jest";
  if (/^\s*(?:ℹ|#)\s*tests \d+\s*$/m.test(output)) return "node";
  if (/^=+ .*\b(?:passed|failed)\b.* =+$/m.test(output)) return "pytest";
  return null;
};

/** Counts from a test run's output when the command is already known to run tests. */
export const parseTestOutput = (rawOutput: string, runnerHint?: string): DetectedTestRun => {
  const output = stripAnsi(rawOutput);
  const runner = inferRunner(output) ?? runnerHint ?? "unknown";
  const counts = COUNT_PARSERS[runner]?.(output) ?? null;
  return { runner, passed: counts?.passed ?? null, failed: counts?.failed ?? null };
};

export const detectTestRun = (command: string, rawOutput: string): DetectedTestRun | null => {
  const output = stripAnsi(rawOutput);
  for (const segment of commandSegments(command)) {
    const found = TEST_RUNNERS.find(([, pattern]) => pattern.test(segment));
    if (found === undefined) continue;
    const runner = PACKAGE_MANAGERS.has(found[0]) ? (inferRunner(output) ?? found[0]) : found[0];
    const counts = COUNT_PARSERS[runner]?.(output) ?? null;
    return { runner, passed: counts?.passed ?? null, failed: counts?.failed ?? null };
  }
  return null;
};

export interface DetectedCommit {
  readonly sha: string;
  readonly message: string;
  readonly filesChanged: number | null;
}

const GIT_COMMIT = /^git(?:\.exe)?\s+(?:-C\s+\S+\s+|-c\s+\S+\s+|--no-pager\s+)*commit\b/;

/** A successful `git commit`, read from the summary git prints: `[branch abc1234] subject`. */
export const detectGitCommit = (command: string, rawOutput: string): DetectedCommit | null => {
  if (!commandSegments(command).some((segment) => GIT_COMMIT.test(segment))) return null;
  const output = stripAnsi(rawOutput);
  const summary = /^\[[^\]\n]*?\s([0-9a-f]{7,40})\]\s+(.*)$/m.exec(output);
  if (summary?.[1] === undefined) return null;
  return {
    sha: summary[1],
    message: summary[2]?.trim() ?? "",
    filesChanged: countIn(output, /(\d+) files? changed/),
  };
};
