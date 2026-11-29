// Shared steps of `pnpm desktop:dev` and `pnpm desktop:dist`: build the web UI when stale, bundle
// the main process (with the whole server) into one plain JavaScript file, and find Electron.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";

import { build } from "esbuild";

import { webBuildNeeded } from "../../../scripts/start.ts";
import { PRODUCT_NAME } from "../src/identity.ts";

export const DESKTOP = resolve(import.meta.dirname, "..");
export const REPO = resolve(DESKTOP, "../..");
/** The app folder Electron runs and electron-builder packs. */
export const APP_DIR = join(DESKTOP, "dist", "app");
export const RELEASE_DIR = join(DESKTOP, "dist", "release");
export const RESOURCES = join(DESKTOP, "resources");
export const WEB_DIST = join(REPO, "apps", "web", "dist");
export const TASKS_DIR = join(REPO, "examples", "tasks");

const require = createRequire(join(DESKTOP, "package.json"));
const desktopPackage = JSON.parse(readFileSync(join(DESKTOP, "package.json"), "utf8")) as {
  version: string;
  description: string;
  license: string;
  author: string;
};

/** Native or Electron-provided modules the bundle loads at run time instead of containing. */
const EXTERNAL = ["electron", "node-pty"];

function run(command: string): void {
  // pnpm is a .cmd shim on Windows, which only a shell can run; the command is a fixed string.
  const result = spawnSync(command, { stdio: "inherit", shell: true, cwd: REPO });
  if (result.status !== 0) throw new Error(`${command} failed`);
}

export function buildWeb(force = false): void {
  if (!force && !webBuildNeeded()) return;
  console.log("Building the Fledge UI…");
  run("pnpm --filter @fledge/web build");
}

/** The package folder of a dependency, through pnpm's links. */
export function packageDir(name: string): string {
  return dirname(require.resolve(`${name}/package.json`));
}

/**
 * Bundles src/main.ts with the server, @fledge/core and their dependencies into
 * dist/app/main.mjs, so the app never relies on TypeScript type stripping or on the workspace
 * layout. Also writes the app's package.json, its window icon, and the licence notices of
 * everything bundled.
 */
export async function bundleApp(): Promise<void> {
  rmSync(APP_DIR, { recursive: true, force: true });
  mkdirSync(APP_DIR, { recursive: true });
  const result = await build({
    entryPoints: [join(DESKTOP, "src", "main.ts")],
    outfile: join(APP_DIR, "main.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    external: EXTERNAL,
    // Bundled CommonJS packages (ws) call require() for Node built-ins, which ESM lacks.
    banner: {
      js: "import { createRequire as __fledgeRequire } from 'node:module'; const require = __fledgeRequire(import.meta.url);",
    },
    metafile: true,
    absWorkingDir: REPO,
    logLevel: "warning",
  });
  writeFileSync(
    join(APP_DIR, "package.json"),
    `${JSON.stringify(
      {
        name: "fledge",
        productName: PRODUCT_NAME,
        version: desktopPackage.version,
        description: desktopPackage.description,
        license: desktopPackage.license,
        author: desktopPackage.author,
        type: "module",
        main: "main.mjs",
      },
      null,
      2,
    )}\n`,
  );
  copyFileSync(join(RESOURCES, "icon.png"), join(APP_DIR, "icon.png"));
  writeFileSync(join(APP_DIR, "THIRD_PARTY_NOTICES.txt"), notices(Object.keys(result.metafile.inputs)));
}

/** The licence text of every npm package with code in the bundle. */
function notices(inputs: ReadonlyArray<string>): string {
  const marker = `node_modules${sep}`;
  const packages = new Map<string, string>();
  for (const input of inputs) {
    const path = resolve(REPO, input);
    const at = path.lastIndexOf(marker);
    if (at < 0) continue;
    const rest = path.slice(at + marker.length).split(sep);
    const name = rest[0]!.startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0]!;
    packages.set(name, path.slice(0, at + marker.length) + name.split("/").join(sep));
  }
  const sections: string[] = [];
  for (const [name, dir] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
    const info = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: string; license?: string };
    const file = ["LICENSE", "LICENSE.md", "LICENSE.txt", "LICENCE", "license", "license.md"]
      .map((candidate) => join(dir, candidate))
      .find((candidate) => existsSync(candidate));
    const text = file === undefined ? `Licence: ${info.license ?? "unknown"}` : readFileSync(file, "utf8").trim();
    sections.push(`${name}@${info.version ?? "?"}\n\n${text}`);
  }
  return `Fledge includes the following packages.\n\n${sections.join(`\n\n${"-".repeat(72)}\n\n`)}\n`;
}

/** The Electron binary, downloaded on first use (pnpm install skips Electron's own download). */
export function electronBinary(): string {
  const dir = packageDir("electron");
  const pathFile = join(dir, "path.txt");
  if (!existsSync(pathFile) || !existsSync(join(dir, "dist", readFileSync(pathFile, "utf8").trim()))) {
    console.log("Downloading Electron (once)…");
    const result = spawnSync(process.execPath, [join(dir, "install.js")], { stdio: "inherit", cwd: dir });
    if (result.status !== 0) throw new Error("Electron could not be downloaded.");
  }
  return join(dir, "dist", readFileSync(pathFile, "utf8").trim());
}
