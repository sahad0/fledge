import type { Task, TaskKind } from "@fledge/core";

// Helpers for choosing a workspace folder or a practice task on the home screen.

const KIND_LABELS: Record<TaskKind, string> = { feature: "Feature", bugfix: "Bug fix", review: "Code review", debug: "Debugging" };

/** The task's one-line summary, or the start of its instructions when the author wrote none. */
export function summaryOf(task: Pick<Task, "summary" | "instructions">): string {
  return task.summary ?? taskSummary(task.instructions);
}

/** "Bug fix", "easy", "Node.js", "30 min": the parts a task row shows, absent ones left out. */
export function taskFacts(task: Pick<Task, "kind" | "difficulty" | "stack" | "timeLimitMinutes">): string[] {
  return [task.kind && KIND_LABELS[task.kind], task.difficulty, task.stack, formatLimit(task.timeLimitMinutes)].filter(
    (part): part is string => typeof part === "string" && part !== "",
  );
}

/** The folder as typed, trimmed and without the quotes a file manager adds when copying a path. */
export function cleanFolder(input: string): string {
  return input.trim().replace(/^"(.*)"$/, "$1").trim();
}

/** Worth asking the server about: an absolute Windows or POSIX path, not a half-typed fragment. */
export function looksAbsolute(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith("\\\\") || path.startsWith("/") || path.startsWith("~");
}

/** The first paragraph of a task's instructions, cut to one readable line. */
export function taskSummary(instructions: string, max = 180): string {
  const paragraph = instructions.trim().split(/\n\s*\n/)[0] ?? "";
  const line = paragraph.replace(/^#+\s*/gm, "").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** "45 min", or null when the task sets no limit. */
export function formatLimit(minutes: number | null | undefined): string | null {
  if (minutes === null || minutes === undefined) return null;
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}
