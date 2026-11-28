import { z } from "zod";

export const TASK_FILE_NAME = "fledge.task.json";

export const TASK_KINDS = ["feature", "bugfix", "review", "debug"] as const;
export const TaskKind = z.enum(TASK_KINDS);
export type TaskKind = z.infer<typeof TaskKind>;

export const TASK_DIFFICULTIES = ["easy", "medium", "hard"] as const;
export const TaskDifficulty = z.enum(TASK_DIFFICULTIES);
export type TaskDifficulty = z.infer<typeof TaskDifficulty>;

/** `fledge.task.json` at a workspace root, as authors write it. */
export const TaskFile = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  instructions: z.string(),
  /** One line for lists, such as the practice library. */
  summary: z.string().optional(),
  kind: TaskKind.optional(),
  difficulty: TaskDifficulty.optional(),
  /** Free text such as "Node.js", or a list such as ["JavaScript", "Node.js"]; joined with ", ". */
  stack: z.union([z.string(), z.array(z.string())]).optional(),
  checklist: z.array(z.string()).optional(),
  testCommand: z.string().optional(),
  timeLimitMinutes: z.number().positive().optional(),
});
export type TaskFile = z.infer<typeof TaskFile>;

/** A task as a session snapshots it at start: optional fields made explicit. */
export interface Task {
  readonly id: string;
  readonly title: string;
  readonly instructions: string;
  readonly summary: string | null;
  readonly kind: TaskKind | null;
  readonly difficulty: TaskDifficulty | null;
  /** The stack as one line: a list in the task file is joined with ", ". */
  readonly stack: string | null;
  readonly checklist: ReadonlyArray<string>;
  readonly testCommand: string | null;
  readonly timeLimitMinutes: number | null;
}

const blankToNull = (value: string | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? null : trimmed;
};

const stackLine = (stack: unknown): string | null =>
  typeof stack === "string"
    ? blankToNull(stack)
    : Array.isArray(stack)
      ? blankToNull(stack.filter((item) => typeof item === "string" && item.trim() !== "").map((item: string) => item.trim()).join(", "))
      : null;

export function normalizeTask(file: TaskFile): Task {
  return {
    id: file.id,
    title: file.title,
    instructions: file.instructions,
    summary: blankToNull(file.summary),
    kind: file.kind ?? null,
    difficulty: file.difficulty ?? null,
    stack: stackLine(file.stack),
    checklist: file.checklist ?? [],
    testCommand: blankToNull(file.testCommand),
    timeLimitMinutes: file.timeLimitMinutes ?? null,
  };
}

/**
 * Fills fields added after a session was recorded, so a task snapshotted by an older version still
 * has every field of `Task`.
 */
export function upgradeTask(task: unknown): Task | null {
  if (task === null || typeof task !== "object") return null;
  const t = task as Partial<Record<keyof Task, unknown>>;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    id: str(t.id) ?? "",
    title: str(t.title) ?? "",
    instructions: str(t.instructions) ?? "",
    summary: str(t.summary),
    kind: TaskKind.safeParse(t.kind).data ?? null,
    difficulty: TaskDifficulty.safeParse(t.difficulty).data ?? null,
    stack: stackLine(t.stack),
    checklist: Array.isArray(t.checklist) ? t.checklist.filter((c) => typeof c === "string") : [],
    testCommand: str(t.testCommand),
    timeLimitMinutes: typeof t.timeLimitMinutes === "number" ? t.timeLimitMinutes : null,
  };
}
