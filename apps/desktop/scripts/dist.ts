// `pnpm desktop:dist`: builds the installer for this system into apps/desktop/dist/release.
// Windows: an NSIS installer that installs for the current user only (no admin rights).
// macOS: a .dmg per architecture. Linux: an AppImage. Nothing is signed or published.
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { build, type Configuration } from "electron-builder";

import { APP_ID, PRODUCT_NAME } from "../src/identity.ts";
import { APP_DIR, DESKTOP, RELEASE_DIR, RESOURCES, TASKS_DIR, WEB_DIST, buildWeb, bundleApp, packageDir } from "./build.ts";

/**
 * node-pty stays a separate native module: the bundle loads it at run time. Only what it needs at
 * run time is copied: its JavaScript, its compiled binaries (the platform's prebuilds, or what
 * the install built from source on Linux), and its licences. Its package.json loses the install
 * scripts and the build-time dependency on node-addon-api, which the packaged app never runs.
 */
function stageNodePty(): void {
  const source = packageDir("node-pty");
  const target = join(APP_DIR, "node_modules", "node-pty");
  const keep = (path: string) => {
    const rel = relative(source, path).split(sep).join("/");
    if (rel === "") return true;
    if (/\.(pdb|map|ts)$/.test(rel) || /\.test\.js$/.test(rel)) return false;
    const top = rel.split("/")[0]!;
    if (top === "prebuilds") {
      const platform = rel.split("/")[1];
      return platform === undefined || platform.startsWith(`${process.platform}-`);
    }
    // winpty's licence, for winpty-agent.exe and winpty.dll in the Windows prebuilds.
    if (["deps", "deps/winpty", "deps/winpty/LICENSE"].includes(rel)) return true;
    // Only the compiled output of a build from source, not node-gyp's makefiles and settings.
    if (top === "build") return rel === "build" || rel === "build/Release" || rel.startsWith("build/Release/");
    return ["lib", "LICENSE"].includes(top);
  };
  cpSync(source, target, { recursive: true, filter: keep });
  const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8")) as Record<string, unknown>;
  delete manifest.scripts;
  delete manifest.dependencies;
  delete manifest.devDependencies;
  writeFileSync(join(target, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  const app = JSON.parse(readFileSync(join(APP_DIR, "package.json"), "utf8")) as Record<string, unknown>;
  app.dependencies = { "node-pty": manifest.version };
  writeFileSync(join(APP_DIR, "package.json"), `${JSON.stringify(app, null, 2)}\n`);
  // electron-builder lists the app's node_modules with the package manager whose lockfile it
  // finds in the project folder. Without one it uses pnpm (from the environment), which sees no
  // workspace package here and moves on to pack apps/desktop's own pnpm tree instead (node-pty's
  // sources and build tools). This lockfile, with the project folder set to APP_DIR below, points
  // it at exactly the staged copy above.
  const lock = {
    name: app.name,
    version: app.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      "": { name: app.name, version: app.version, dependencies: app.dependencies },
      "node_modules/node-pty": { version: manifest.version, license: manifest.license },
    },
  };
  writeFileSync(join(APP_DIR, "package-lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
}

const electronVersion = (JSON.parse(readFileSync(join(packageDir("electron"), "package.json"), "utf8")) as { version: string })
  .version;

const config: Configuration = {
  appId: APP_ID,
  productName: PRODUCT_NAME,
  copyright: "Copyright Fledge contributors",
  electronVersion,
  // The project folder is APP_DIR itself (see the build call), so it is the app as well.
  directories: { output: RELEASE_DIR, buildResources: RESOURCES },
  files: ["**/*"],
  asar: true,
  // node-pty's binaries, its ConPTY helper agent and its worker scripts must be real files.
  asarUnpack: ["node_modules/node-pty/**"],
  // Plain folders next to app.asar, so the server serves and copies them like any other folder.
  extraResources: [
    { from: WEB_DIST, to: "web" },
    { from: TASKS_DIR, to: "tasks", filter: ["**/*", "!**/node_modules/**"] },
  ],
  // node-pty ships Node-API binaries that load in Electron as they are; nothing is rebuilt.
  npmRebuild: false,
  nodeGypRebuild: false,
  buildDependenciesFromSource: false,
  electronLanguages: ["en-US"],
  electronFuses: {
    // node-pty forks a helper (with ELECTRON_RUN_AS_NODE) to close Windows terminals cleanly.
    runAsNode: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
  },
  publish: null,
  win: {
    target: [{ target: "nsis", arch: ["x64"] }],
    icon: "icon.ico",
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    allowElevation: false,
    runAfterFinish: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: PRODUCT_NAME,
    uninstallDisplayName: PRODUCT_NAME,
    // Recorded sessions live in ~/.fledge and are never touched by the uninstaller.
    deleteAppDataOnUninstall: false,
    artifactName: "Fledge-Setup-${version}.${ext}",
    // Removes the installer copy electron-builder keeps for an auto-updater Fledge does not have.
    include: "installer.nsh",
    differentialPackage: false,
  },
  mac: {
    target: [{ target: "dmg", arch: ["arm64", "x64"] }],
    icon: "icon.icns",
    category: "public.app-category.developer-tools",
    // Ad-hoc signed only, so Apple silicon runs it; not notarized.
    identity: "-",
    hardenedRuntime: false,
    artifactName: "Fledge-${version}-${arch}.${ext}",
  },
  linux: {
    target: [{ target: "AppImage", arch: ["x64"] }],
    icon: "icon.png",
    category: "Development",
    executableName: "fledge",
    artifactName: "Fledge-${version}-${arch}.${ext}",
  },
};

buildWeb(true);
await bundleApp();
stageNodePty();
rmSync(RELEASE_DIR, { recursive: true, force: true });
const artifacts = await build({ projectDir: APP_DIR, config, publish: "never" });
console.log(`\nBuilt:\n${artifacts.map((artifact) => `  ${relative(DESKTOP, artifact)}`).join("\n")}`);
