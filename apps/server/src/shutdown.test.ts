import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterAll, describe, expect, it } from "vitest";

import { createDemoWorkspace } from "../../../scripts/create-demo-workspace.ts";

const MAIN = resolve(import.meta.dirname, "main.ts");

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("the fledge command", () => {
  const dir = mkdtempSync(join(tmpdir(), "fledge-shutdown-"));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("shuts down cleanly on Ctrl+C: terminals end, the process exits, the database stays sound", async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, FLEDGE_HOME: join(dir, "home"), FLEDGE_PRACTICE_DIR: join(dir, "practice") };
    delete env.FLEDGE_PORT;
    // Windows cannot deliver Ctrl+C to another process's console, so there the launcher's IPC
    // "shutdown" message runs the very same handler; elsewhere it gets a real SIGINT.
    const child = spawn(process.execPath, [MAIN, "--no-open", "--port", "0"], {
      env,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    });
    let stdout = "";
    child.stdout!.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr!.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    const exited = new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
    try {
      const url = await new Promise<URL>((done, fail) => {
        const timer = setTimeout(() => fail(new Error(`no URL printed:\n${stdout}`)), 20_000);
        child.stdout!.on("data", () => {
          const match = /Open (http:\/\/\S+)/.exec(stdout);
          if (match !== null) {
            clearTimeout(timer);
            done(new URL(match[1]!));
          }
        });
      });
      const token = new URLSearchParams(url.hash.slice(1)).get("token")!;
      const api = async (method: string, path: string, body?: unknown) => {
        const response = await fetch(`${url.origin}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return response.json() as Promise<any>;
      };
      const workspace = await createDemoWorkspace(join(dir, "workspace"));
      const session = await api("POST", "/api/sessions", { workspaceRoot: workspace });
      const terminal = await api("POST", `/api/sessions/${session.id}/terminals`, { kind: "shell" });
      expect(alive(terminal.pid)).toBe(true);

      if (process.platform === "win32") child.send("shutdown");
      else child.kill("SIGINT");
      const code = await Promise.race([
        exited,
        new Promise<"timeout">((done) => setTimeout(() => done("timeout"), 10_000)),
      ]);
      expect(code, stdout).toBe(0);
      expect(stdout).toContain("Stopping Fledge");
      // The shell's own process is gone (node-pty closes it; allow the OS a moment).
      for (let wait = 0; wait < 20 && alive(terminal.pid); wait += 1) await new Promise((done) => setTimeout(done, 100));
      expect(alive(terminal.pid)).toBe(false);

      const db = new DatabaseSync(join(dir, "home", "fledge.sqlite"));
      try {
        expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
        expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 1 });
        expect((db.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n).toBeGreaterThanOrEqual(2);
      } finally {
        db.close();
      }
    } finally {
      // Only the process this test started, by its PID.
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  }, 60_000);
});
