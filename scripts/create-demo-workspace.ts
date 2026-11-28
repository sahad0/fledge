// Copies an example task into a new folder and makes it a git repository with one commit, ready
// to open as a Fledge session. Usage: node scripts/create-demo-workspace.ts <target> [task]
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const EXAMPLES = resolve(import.meta.dirname, "../examples/tasks");

function git(cwd: string, args: string[]): void {
  // Identity and signing are set for this one commit only; no git config is written.
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Fledge demo",
      "-c",
      "user.email=demo@fledge.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    { cwd, stdio: "ignore" },
  );
}

export function createDemoWorkspace(target: string, task = "cart-totals"): string {
  const source = join(EXAMPLES, task);
  if (!existsSync(source)) throw new Error(`No example task ${task} in ${EXAMPLES}.`);
  const destination = resolve(target);
  if (existsSync(destination) && readdirSync(destination).length > 0) {
    throw new Error(`${destination} already exists and is not empty.`);
  }
  cpSync(source, destination, { recursive: true });
  git(destination, ["init", "--quiet"]);
  git(destination, ["add", "-A"]);
  git(destination, ["commit", "--quiet", "-m", `Start ${task}`]);
  return destination;
}

if (import.meta.main) {
  const [target, task] = process.argv.slice(2);
  if (target === undefined) {
    console.error("Usage: node scripts/create-demo-workspace.ts <target-folder> [task]");
    process.exit(1);
  }
  console.log(`Created ${createDemoWorkspace(target, task)}`);
}
