// `pnpm desktop:dev`: builds what is stale and runs the desktop app from the repository, with
// the menu's developer tools. Arguments after `--` go to Electron. Ctrl+C quits the app cleanly.
import { spawn } from "node:child_process";

import { APP_DIR, bundleApp, buildWeb, electronBinary } from "./build.ts";

buildWeb();
await bundleApp();
const electron = electronBinary();

const env = { ...process.env };
// Set, it would start Electron as plain Node instead of as the app.
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [APP_DIR, ...process.argv.slice(2)], { stdio: "inherit", env });
// Ctrl+C reaches Electron too, which shuts the server down; wait for it rather than die first.
process.on("SIGINT", () => undefined);
child.on("exit", (code, signal) => process.exit(code ?? (signal === null ? 0 : 1)));
