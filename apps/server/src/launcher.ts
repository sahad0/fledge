// Opening the UI from the `fledge` command: an app-style Edge or Chrome window when one is
// installed, otherwise the default browser.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { childEnv } from "./config.ts";
import { findExecutable } from "./tools.ts";

/** Where Edge and Chrome install, most preferred first. Edge ships with Windows 11. */
export function appBrowserCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (platform === "win32") {
    const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter(
      (root): root is string => root !== undefined && root !== "",
    );
    return [
      ...roots.map((root) => join(root, "Microsoft", "Edge", "Application", "msedge.exe")),
      ...roots.map((root) => join(root, "Google", "Chrome", "Application", "chrome.exe")),
    ];
  }
  if (platform === "darwin") {
    return [
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ];
  }
  return ["microsoft-edge", "microsoft-edge-stable", "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]
    .map((name) => findExecutable(name, env))
    .filter((path): path is string => path !== null);
}

export function findAppBrowser(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return appBrowserCandidates(platform, env).find((path) => existsSync(path)) ?? null;
}

/** The command that opens `url`: an app window when a Chromium browser is found. */
export function openCommand(
  url: string,
  browser: string | null,
  platform: NodeJS.Platform = process.platform,
): { file: string; args: string[]; how: "app" | "browser" } {
  if (browser !== null) return { file: browser, args: [`--app=${url}`], how: "app" };
  if (platform === "win32") {
    // `start` is a cmd.exe builtin; the empty string is the window title it would otherwise eat.
    return { file: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/c", "start", '""', `"${url}"`], how: "browser" };
  }
  if (platform === "darwin") return { file: "open", args: [url], how: "browser" };
  return { file: "xdg-open", args: [url], how: "browser" };
}

/** Starts the browser detached, so it outlives neither more nor less than the user wants. */
export function openUi(url: string): "app" | "browser" | null {
  const { file, args, how } = openCommand(url, findAppBrowser());
  try {
    const child = spawn(file, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: how === "browser",
      windowsVerbatimArguments: how === "browser" && process.platform === "win32",
      env: childEnv(),
    });
    child.on("error", () => undefined);
    child.unref();
    return how;
  } catch {
    return null;
  }
}
