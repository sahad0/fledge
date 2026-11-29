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

/**
 * The words of a command line, split into simple commands at `&&`, `||`, `;`, `|` and newlines
 * outside quotes, each a list of words with their quotes removed. Close enough to bash and
 * PowerShell for recognising a command; never used to run anything.
 */
function commandWords(line: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: '"' | "'" | null = null;
  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (quote !== null) {
      if (char === quote) quote = null;
      else word += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      inWord = true;
    } else if (char === ";" || char === "|" || char === "\n" || char === "\r") {
      endCommand();
    } else if (char === "&" && line[index + 1] === "&") {
      endCommand();
      index += 1;
    } else if (/\s/.test(char)) {
      endWord();
    } else {
      word += char;
      inWord = true;
    }
  }
  endCommand();
  return commands;
}

/** git's own options that take their value as the next word. */
const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--exec-path", "--list-cmds"]);

/** The git subcommand a simple command runs, or null when it does not run git. */
function gitSubcommand(words: ReadonlyArray<string>): string | null {
  let index = 0;
  // PowerShell's call operator, env assignments, and wrappers that run the rest as a command.
  while (index < words.length && (words[index] === "&" || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index]!) || ["time", "exec", "command", "nohup"].includes(words[index]!))) {
    index += 1;
  }
  const program = (words[index] ?? "").split(/[\\/]/).pop()!.toLowerCase();
  if (program !== "git" && program !== "git.exe") return null;
  for (index += 1; index < words.length; index += 1) {
    const word = words[index]!;
    if (!word.startsWith("-")) return word;
    if (GIT_OPTIONS_WITH_VALUE.has(word)) index += 1;
  }
  return null;
}

/** Whether a command line runs `git commit` anywhere in it, however git is invoked. An alias cannot be known. */
export const runsGitCommit = (command: string): boolean => commandWords(unwrapShell(command)).some((words) => gitSubcommand(words) === "commit");

/** Every successful commit a command line made, read from the summaries git prints: `[branch abc1234] subject`. */
export const detectGitCommits = (command: string, rawOutput: string): DetectedCommit[] => {
  if (!runsGitCommit(command)) return [];
  const output = stripAnsi(rawOutput);
  const commits: DetectedCommit[] = [];
  const summaries = [...output.matchAll(/^\[[^\]\n]*?\s([0-9a-f]{7,40})\]\s+(.*)$/gm)];
  for (const [index, summary] of summaries.entries()) {
    // Each commit's file count is between its summary and the next one.
    const rest = output.slice(summary.index! + summary[0].length, summaries[index + 1]?.index ?? output.length);
    commits.push({ sha: summary[1]!, message: summary[2]?.trim() ?? "", filesChanged: countIn(rest, /(\d+) files? changed/) });
  }
  return commits;
};

/** The first successful `git commit` in a command line's output; see `detectGitCommits`. */
export const detectGitCommit = (command: string, rawOutput: string): DetectedCommit | null => detectGitCommits(command, rawOutput)[0] ?? null;
