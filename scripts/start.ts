// `pnpm start`: builds the web UI when it is missing or older than its sources, then runs the
// `fledge` command in this process. Arguments pass through: `pnpm start -- --no-open --port 4400`.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const WEB = resolve(import.meta.dirname, "../apps/web");
const BUILT = join(WEB, "dist", "index.html");
const SOURCES = ["src", "public", "index.html", "vite.config.ts", "package.json"];

function newestMtime(path: string): number {
  if (!existsSync(path)) return 0;
  const info = statSync(path);
  if (!info.isDirectory()) return info.mtimeMs;
  let newest = info.mtimeMs;
  for (const entry of readdirSync(path)) newest = Math.max(newest, newestMtime(join(path, entry)));
  return newest;
}

export function webBuildNeeded(): boolean {
  if (!existsSync(BUILT)) return true;
  const built = statSync(BUILT).mtimeMs;
  return SOURCES.some((source) => newestMtime(join(WEB, source)) > built);
}

if (import.meta.main) {
  if (webBuildNeeded()) {
    console.log("Building the Fledge UI…");
    // pnpm is a .cmd shim on Windows, which only a shell can run. The command is a fixed
    // string because Node warns about passing separate arguments through a shell.
    const result = spawnSync("pnpm --filter @fledge/web build", { stdio: "inherit", shell: true });
    if (result.status !== 0) {
      console.error("The UI build failed; fix the error above and run pnpm start again.");
      process.exit(result.status ?? 1);
    }
  }
  await import("../apps/server/src/main.ts");
}
