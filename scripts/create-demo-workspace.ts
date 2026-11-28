// Copies an example task into a new folder and makes it a git repository with one commit, ready
// to open as a Fledge session. Usage: node scripts/create-demo-workspace.ts <target> [task]
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { copyTaskToRepo } from "../apps/server/src/library.ts";

export const EXAMPLES = resolve(import.meta.dirname, "../examples/tasks");

export async function createDemoWorkspace(target: string, task = "cart-totals"): Promise<string> {
  const source = join(EXAMPLES, task);
  if (!existsSync(source)) throw new Error(`No example task ${task} in ${EXAMPLES}.`);
  return copyTaskToRepo(source, target, `Start ${task}`);
}

if (import.meta.main) {
  const [target, task] = process.argv.slice(2);
  if (target === undefined) {
    console.error("Usage: node scripts/create-demo-workspace.ts <target-folder> [task]");
    process.exit(1);
  }
  console.log(`Created ${await createDemoWorkspace(target, task)}`);
}
