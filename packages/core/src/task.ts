import { z } from "zod";

export const TASK_FILE_NAME = "fledge.task.json";

/** `fledge.task.json` at a workspace root, as authors write it. */
export const TaskFile = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  instructions: z.string(),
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
  readonly checklist: ReadonlyArray<string>;
  readonly testCommand: string | null;
  readonly timeLimitMinutes: number | null;
}

export function normalizeTask(file: TaskFile): Task {
  const testCommand = file.testCommand?.trim();
  return {
    id: file.id,
    title: file.title,
    instructions: file.instructions,
    checklist: file.checklist ?? [],
    testCommand: testCommand === undefined || testCommand === "" ? null : testCommand,
    timeLimitMinutes: file.timeLimitMinutes ?? null,
  };
}
