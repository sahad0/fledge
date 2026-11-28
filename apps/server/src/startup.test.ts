import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { openDatabase } from "./db.ts";
import { appBrowserCandidates, openCommand } from "./launcher.ts";
import { TOOL_SPECS, toolInfo } from "./tools.ts";

describe("launcher", () => {
  it("prefers Edge, then Chrome, in the usual Windows install folders", () => {
    const candidates = appBrowserCandidates("win32", {
      ProgramFiles: "C:\\Program Files",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
      LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local",
    });
    expect(candidates[0]).toMatch(/Microsoft[\\/]Edge[\\/]Application[\\/]msedge\.exe$/);
    expect(candidates.at(-1)).toMatch(/Google[\\/]Chrome[\\/]Application[\\/]chrome\.exe$/);
    expect(candidates).toHaveLength(6);
  });

  it("opens an app window when a browser is found, else the default browser", () => {
    const url = "http://127.0.0.1:4317/launch/abc";
    expect(openCommand(url, "C:\\Edge\\msedge.exe", "win32")).toEqual({
      file: "C:\\Edge\\msedge.exe",
      args: [`--app=${url}`],
      how: "app",
    });
    const fallback = openCommand(url, null, "win32");
    expect(fallback.how).toBe("browser");
    expect(fallback.args).toEqual(["/d", "/c", "start", '""', `"${url}"`]);
    expect(openCommand(url, null, "darwin")).toEqual({ file: "open", args: [url], how: "browser" });
    expect(openCommand(url, null, "linux")).toEqual({ file: "xdg-open", args: [url], how: "browser" });
  });
});

describe("tool install hints", () => {
  it("offers the install command and page only for a missing tool, never for the shell", () => {
    for (const spec of TOOL_SPECS) {
      expect(toolInfo(spec, true, "1.0.0")).toMatchObject({ installed: true, installCommand: null, installUrl: null });
      const missing = toolInfo(spec, false, null);
      if (spec.kind === "shell") {
        expect(missing).toMatchObject({ installCommand: null, installUrl: null });
      } else {
        expect(missing.installCommand).toMatch(/^npm install -g @/);
        expect(missing.installUrl).toMatch(/^https:\/\/(code\.claude\.com|github\.com)\//);
      }
    }
  });
});

describe("database upgrade", () => {
  it("adds the branch column and notes table to a database from before them", () => {
    const dir = mkdtempSync(join(tmpdir(), "fledge-db-"));
    const file = join(dir, "fledge.sqlite");
    try {
      const old = new DatabaseSync(file);
      old.exec(`CREATE TABLE sessions (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, provider TEXT, model TEXT,
        created_at TEXT NOT NULL, ended_at TEXT, has_gap INTEGER NOT NULL DEFAULT 0, start_head TEXT,
        head_sha TEXT, task_json TEXT, hook_token TEXT NOT NULL UNIQUE)`);
      old.exec("INSERT INTO sessions (id, title, workspace_root, created_at, hook_token) VALUES ('s', 't', '/w', 'now', 'h')");
      old.close();

      const db = openDatabase(file);
      const row = db.prepare("SELECT id, branch FROM sessions").get() as { id: string; branch: string | null };
      expect(row).toEqual({ id: "s", branch: null });
      expect(db.prepare("SELECT COUNT(*) AS n FROM notes").get()).toEqual({ n: 0 });
      db.close();
      // Opening again is a no-op.
      openDatabase(file).close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
