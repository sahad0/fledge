#!/usr/bin/env node
import { startServer } from "./app.ts";
import { configFromEnv } from "./config.ts";

// node-pty forks a helper with this process's flags when it closes a Windows terminal. Under
// `node --watch` the helper sends watch messages instead of its answer and node-pty throws.
if (process.execArgv.some((flag) => flag.startsWith("--watch"))) {
  console.error("Fledge cannot run under node --watch: closing a terminal would crash it.");
  process.exit(1);
}

// A terminal that fails to close must not take the recording server down with it.
process.on("uncaughtException", (error) => {
  if (error instanceof Error && error.stack?.includes("windowsPtyAgent") === true) {
    console.error(`A terminal did not close cleanly: ${error.message}`);
    return;
  }
  console.error(error);
  process.exit(1);
});

const server = await startServer(configFromEnv());
console.log(`Fledge is running. Open ${server.uiUrl}`);

let closing = false;
const shutdown = () => {
  if (closing) return;
  closing = true;
  void server.close().then(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
