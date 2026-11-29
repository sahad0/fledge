#!/usr/bin/env node
// The `fledge` command: starts the server on port 4317 or the next free one, serves the built UI
// and opens it. Flags: --port <n> (first port to try), --no-open, --ui-origin <origin> (dev).
import { startServer } from "./app.ts";
import { configFromEnv } from "./config.ts";
import { openUi } from "./launcher.ts";
import { isTerminalCloseError } from "./terminals.ts";

/** Ports tried after the first one when it is taken. */
const PORT_FALLBACK = 20;

// node-pty forks a helper with this process's flags when it closes a Windows terminal. Under
// `node --watch` the helper sends watch messages instead of its answer and node-pty throws.
if (process.execArgv.some((flag) => flag.startsWith("--watch"))) {
  console.error("Fledge cannot run under node --watch: closing a terminal would crash it.");
  process.exit(1);
}

// A terminal that fails to close must not take the recording server down with it.
process.on("uncaughtException", (error) => {
  if (isTerminalCloseError(error)) {
    console.error(`A terminal did not close cleanly: ${error.message}`);
    return;
  }
  console.error(error);
  process.exit(1);
});

const argv = process.argv.slice(2);
const config = configFromEnv(process.env, argv);

let server: Awaited<ReturnType<typeof startServer>>;
try {
  server = await startServer(config, { portFallback: PORT_FALLBACK });
} catch (error) {
  console.error(`Fledge could not start: ${(error as Error).message}`);
  process.exit(1);
}
if (config.port !== 0 && server.port !== config.port) {
  console.log(`Port ${config.port} is in use, so Fledge is using ${server.port}.`);
}
console.log(`Fledge is running. Open ${server.uiUrl}`);

if (!argv.includes("--no-open")) {
  const how = openUi(server.launchUrl());
  if (how === "app") console.log("Opened Fledge in an app window.");
  else if (how === "browser") console.log("Opened Fledge in your default browser.");
  else console.log("Could not open a browser; open the link above yourself.");
}
console.log("Press Ctrl+C to stop.");

let closing = false;
const shutdown = () => {
  // A second Ctrl+C, or a close that hangs, still exits.
  if (closing) process.exit(1);
  closing = true;
  console.log("Stopping Fledge: ending terminals and closing the database.");
  setTimeout(() => process.exit(1), 5_000).unref();
  void server.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGHUP", shutdown);
// Windows cannot send Ctrl+C to another process's console: a parent holding an IPC channel (a
// wrapper, or the shutdown test) asks for the same shutdown with a message.
process.on("message", (message) => {
  if (message === "shutdown") shutdown();
});
