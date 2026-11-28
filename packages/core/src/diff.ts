import { structuredPatch } from "diff";

/** One hunk of a unified diff, as Claude Code's Edit and Write tools report it. */
export interface DiffHunk {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: ReadonlyArray<string>;
}

export interface DiffResult {
  /** Unified diff text; null when the diff could not be computed in time. */
  readonly diff: string | null;
  readonly additions: number | null;
  readonly deletions: number | null;
}

const NO_NEWLINE = "\\ No newline at end of file";

export function hunkStats(hunks: ReadonlyArray<DiffHunk>): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith("+")) additions += 1;
      else if (line.startsWith("-")) deletions += 1;
    }
  }
  return { additions, deletions };
}

const range = (start: number, count: number) => (count === 1 ? `${start}` : `${start},${count}`);

/** Unified diff text for `path` from hunks; `/dev/null` stands in for a missing side. */
export function formatUnifiedDiff(
  path: string,
  hunks: ReadonlyArray<DiffHunk>,
  options: { created?: boolean; deleted?: boolean } = {},
): string {
  const header = [
    `--- ${options.created ? "/dev/null" : `a/${path}`}`,
    `+++ ${options.deleted ? "/dev/null" : `b/${path}`}`,
  ];
  const body = hunks.flatMap((hunk) => [
    `@@ -${range(hunk.oldStart, hunk.oldLines)} +${range(hunk.newStart, hunk.newLines)} @@`,
    ...hunk.lines,
  ]);
  return [...header, ...body].join("\n") + "\n";
}

/** Diff stats from unified diff text, ignoring the `---`/`+++` file headers. */
export function unifiedDiffStats(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ") || line.startsWith("--- ")) continue;
    if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
  }
  return { additions, deletions };
}

/**
 * Line diff between two versions of a file. `null` means the file does not exist on that side.
 * Gives up after `timeoutMs` on pathological inputs and returns null fields.
 */
export function diffTexts(
  path: string,
  before: string | null,
  after: string | null,
  timeoutMs = 2_000,
): DiffResult {
  const patch = structuredPatch(path, path, before ?? "", after ?? "", undefined, undefined, {
    context: 3,
    timeout: timeoutMs,
  });
  if (patch === undefined) return { diff: null, additions: null, deletions: null };
  const hunks = patch.hunks.map((hunk) => ({
    ...hunk,
    lines: hunk.lines.filter((line) => line !== NO_NEWLINE),
  }));
  const stats = hunkStats(hunks);
  if (hunks.length === 0) return { diff: "", additions: 0, deletions: 0 };
  return {
    diff: formatUnifiedDiff(path, hunks, { created: before === null, deleted: after === null }),
    ...stats,
  };
}
