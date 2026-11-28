// Unified diff parsing for display. The server sends diffs as text (see FileChange.diff and
// file.edit events); this turns them into rows with line numbers.

export type DiffLineKind = "add" | "del" | "context" | "hunk" | "note";

export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly text: string;
  readonly oldNo: number | null;
  readonly newNo: number | null;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

export function parseUnifiedDiff(diff: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  const raw = diff.endsWith("\n") ? diff.slice(0, -1) : diff;
  if (raw === "") return lines;
  for (const line of raw.split("\n")) {
    const hunk = HUNK.exec(line);
    if (hunk !== null) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      lines.push({ kind: "hunk", text: line, oldNo: null, newNo: null });
      continue;
    }
    if (!inHunk) continue; // file headers (---, +++, diff --git, index)
    if (line.startsWith("\\")) {
      lines.push({ kind: "note", text: line.slice(1).trim(), oldNo: null, newNo: null });
    } else if (line.startsWith("+")) {
      lines.push({ kind: "add", text: line.slice(1), oldNo: null, newNo: newNo++ });
    } else if (line.startsWith("-")) {
      lines.push({ kind: "del", text: line.slice(1), oldNo: oldNo++, newNo: null });
    } else {
      lines.push({ kind: "context", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
    }
  }
  return lines;
}

/** Line numbers in the new file that a diff added or changed, ascending. */
export function changedLines(diff: string): number[] {
  const lines: number[] = [];
  for (const line of parseUnifiedDiff(diff)) {
    if (line.kind === "add" && line.newNo !== null) lines.push(line.newNo);
  }
  return lines;
}

export function formatStats(additions: number | null, deletions: number | null): string {
  if (additions === null && deletions === null) return "";
  return `+${additions ?? 0} −${deletions ?? 0}`;
}
