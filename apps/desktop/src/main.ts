// The Fledge desktop app: runs the Fledge server inside Electron's main process and shows its UI
// in one window. The server is the same code `pnpm start` runs; this file only hosts it.
import { join } from "node:path";

import { app, BrowserWindow, dialog, screen, session, shell, type WebContents } from "electron";

import { startServer, type RunningServer } from "../../server/src/app.ts";
import { configFromEnv } from "../../server/src/config.ts";
import { isTerminalCloseError } from "../../server/src/terminals.ts";

import { APP_ID } from "./identity.ts";
import { installMenu } from "./menu.ts";
import { appLocations, profileDir } from "./paths.ts";
import {
  externalUrl,
  isAllowedPermission,
  isAllowedRequest,
  isAppUrl,
  REMOTE_DEBUGGING_SWITCHES,
  remoteDebuggingAllowed,
} from "./security.ts";
import { loadWindowState, MIN_SIZE, placeWindow, saveWindowState, stateFrom } from "./windowState.ts";

/** Ports tried after 4317 (or FLEDGE_PORT) before any free port, as `pnpm start` does. */
const PORT_FALLBACK = 20;
/** The UI's darkest background (`--bg-0`), shown before the first paint. */
const BACKGROUND = "#0e0e0e";
/** A shutdown that hangs still ends the app, like a second Ctrl+C. */
const QUIT_TIMEOUT_MS = 5_000;

let server: RunningServer | null = null;
let window: BrowserWindow | null = null;
let stopping = false;
let stopped = false;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// The same rule as the `fledge` command: a terminal that fails to close must not take the
// recording server down; anything else is fatal.
process.on("uncaughtException", (error) => {
  if (isTerminalCloseError(error)) {
    console.error(`A terminal did not close cleanly: ${error.message}`);
    return;
  }
  console.error(error);
  dialog.showErrorBox("Fledge stopped", `Fledge hit an error it cannot recover from:\n\n${message(error)}`);
  app.exit(1);
});

// Chromium reads these when it starts its DevTools server, which is after this script runs.
if (!remoteDebuggingAllowed(app.isPackaged, process.env)) {
  for (const name of REMOTE_DEBUGGING_SWITCHES) app.commandLine.removeSwitch(name);
}

const profile = profileDir(process.env);
if (profile !== null) app.setPath("userData", profile);
if (process.platform === "win32") app.setAppUserModelId(APP_ID);
app.enableSandbox();

if (!app.requestSingleInstanceLock()) {
  // Another Fledge window is open: it comes to the front (below) and this copy ends.
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.on("window-all-closed", () => app.quit());
  app.on("will-quit", stopServer);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => app.quit());
  app.whenReady().then(start, (error: unknown) => fail(error));
}

function fail(error: unknown): void {
  dialog.showErrorBox("Fledge could not start", message(error));
  app.exit(1);
}

async function start(): Promise<void> {
  installMenu({ developer: !app.isPackaged });
  try {
    const locations = appLocations({
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
    });
    // FLEDGE_HOME, FLEDGE_PORT and the other FLEDGE_* settings work as they do for `pnpm start`.
    const config = configFromEnv(process.env, [], { ...locations, version: app.getVersion() });
    server = await startServer(config, { portFallback: PORT_FALLBACK, anyFreePort: true });
  } catch (error) {
    fail(error);
    return;
  }
  console.log(`Fledge is running on ${server.origin}.`);
  lockDown(server.origin);
  createWindow(server);
}

/**
 * No permissions but clipboard writes from the app itself, no requests to anything but the local
 * server, no navigation away from it.
 */
function lockDown(origin: string): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_contents, permission, callback, details) =>
    callback(isAllowedPermission(permission, details.requestingUrl, origin)),
  );
  ses.setPermissionCheckHandler((_contents, permission, requestingOrigin) =>
    isAllowedPermission(permission, requestingOrigin, origin),
  );
  ses.setDevicePermissionHandler(() => false);
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isAllowedRequest(details.url, origin) }));

  const openOutside = (url: string) => {
    const external = externalUrl(url, origin);
    if (external !== null) void shell.openExternal(external);
  };
  const guard = (contents: WebContents) => {
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      openOutside(url);
      return { action: "deny" };
    });
    contents.on("will-navigate", (event) => {
      if (isAppUrl(event.url, origin)) return;
      event.preventDefault();
      openOutside(event.url);
    });
    contents.on("will-redirect", (event) => {
      if (!isAppUrl(event.url, origin)) event.preventDefault();
    });
  };
  for (const contents of BrowserWindow.getAllWindows().map((win) => win.webContents)) guard(contents);
  app.on("web-contents-created", (_event, contents) => guard(contents));
}

function createWindow(running: RunningServer): void {
  const stateFile = join(app.getPath("userData"), "window-state.json");
  const primary = screen.getPrimaryDisplay();
  const displays = [primary, ...screen.getAllDisplays().filter((display) => display.id !== primary.id)];
  const placement = placeWindow(
    loadWindowState(stateFile),
    displays.map((display) => display.workArea),
  );
  const win = new BrowserWindow({
    ...(placement.x === undefined ? {} : { x: placement.x, y: placement.y }),
    width: placement.width,
    height: placement.height,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    title: "Fledge",
    icon: process.platform === "darwin" ? undefined : join(app.getAppPath(), "icon.png"),
    backgroundColor: BACKGROUND,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
      spellcheck: false,
    },
  });
  window = win;
  const save = () => saveWindowState(stateFile, stateFrom(win.getNormalBounds(), win.isMaximized()));
  // The title stays "Fledge" whatever the page calls itself.
  win.on("page-title-updated", (event) => event.preventDefault());
  win.once("ready-to-show", () => {
    if (placement.maximized) win.maximize();
    win.show();
  });
  win.on("close", save);
  // Windows is logging off or shutting down: save now, the process may not get another chance.
  win.on("session-end", () => {
    save();
    app.quit();
  });
  win.on("closed", () => {
    if (window === win) window = null;
  });
  // The one-use launch link moves on to the UI with the token in the fragment, as for a browser.
  void win.loadURL(running.launchUrl());
}

function showWindow(): void {
  if (window === null) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/**
 * Quitting runs the server's own shutdown, the one Ctrl+C runs for `pnpm start`: terminals end,
 * then the database closes. Electron waits for it, and gives up after QUIT_TIMEOUT_MS.
 */
function stopServer(event: Electron.Event): void {
  if (server === null || stopped) return;
  event.preventDefault();
  if (stopping) return;
  stopping = true;
  console.log("Stopping Fledge: ending terminals and closing the database.");
  const timer = setTimeout(() => app.exit(1), QUIT_TIMEOUT_MS);
  server.close().then(
    () => {
      clearTimeout(timer);
      stopped = true;
      app.quit();
    },
    (error: unknown) => {
      console.error(error);
      app.exit(1);
    },
  );
}
