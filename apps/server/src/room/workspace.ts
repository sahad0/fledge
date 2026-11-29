// The workspace for an interview. The v1 consent descriptor carries the task as text only (title,
// summary, time limit), so Fledge makes a fresh git repository under the practice folder holding
// just a fledge.task.json built from it. Nothing is fetched from, or run for, the company.
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

import { TASK_FILE_NAME, type ConsentDescriptor, type TaskFile } from "@fledge/core";

import { initRepoWithCommit, safeFolderName } from "../library.ts";

const stamp = (date: Date) => date.toISOString().replace(/\.\d+Z$/, "").replace(/[-:]/g, "").replace("T", "-");

/** The task file an interview workspace starts with, from the descriptor's text. */
export function interviewTaskFile(descriptor: ConsentDescriptor): TaskFile {
  const { task } = descriptor;
  return {
    id: `interview-${descriptor.interviewId}`,
    title: task.title,
    instructions: task.summary ?? "The interviewer gave no written instructions with this task.",
    ...(task.timeLimitMinutes === null ? {} : { timeLimitMinutes: task.timeLimitMinutes }),
  };
}

/** Where the workspace will go, before it exists: `<practiceDir>/interview-<company>-<time>`. */
export function plannedInterviewFolder(practiceDir: string, descriptor: ConsentDescriptor, now: Date): string {
  const parent = resolve(practiceDir);
  const base = `interview-${safeFolderName(descriptor.company.name.toLowerCase())}-${stamp(now)}`;
  let destination = join(parent, base);
  for (let n = 2; existsSync(destination); n += 1) destination = join(parent, `${base}-${n}`);
  return destination;
}

/** Creates the folder, writes the task file and commits it. Writes nothing outside `practiceDir`. */
export async function createInterviewWorkspace(practiceDir: string, destination: string, descriptor: ConsentDescriptor): Promise<string> {
  const parent = resolve(practiceDir);
  const inside = relative(parent, destination);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) throw new Error("The interview folder escapes the practice folder.");
  await mkdir(destination, { recursive: true });
  try {
    await writeFile(join(destination, TASK_FILE_NAME), `${JSON.stringify(interviewTaskFile(descriptor), null, 2)}\n`, "utf8");
    await initRepoWithCommit(destination, `Start interview ${descriptor.interviewId}`);
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
  return destination;
}
