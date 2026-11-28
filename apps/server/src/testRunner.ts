import { spawn } from "node:child_process";

import { childEnv } from "./config.ts";

export const TEST_TIMEOUT_MS = 5 * 60 * 1000;
export const MAX_OUTPUT_BYTES = 16 * 1024;

export interface CommandResult {
  readonly command: string;
  /** Null when the run timed out or was killed by a signal. */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  /** The end of stdout and stderr as they interleaved, where test runners print their summary. */
  readonly output: string;
  readonly outputTruncated: boolean;
}

/** Keeps the last `max` bytes of output and counts what it dropped. */
function outputTail(max: number) {
  const chunks: Buffer[] = [];
  let kept = 0;
  let dropped = 0;
  return {
    push(chunk: Buffer) {
      chunks.push(chunk);
      kept += chunk.length;
      while (chunks.length > 1 && kept - chunks[0]!.length >= max) {
        const first = chunks.shift()!;
        kept -= first.length;
        dropped += first.length;
      }
    },
    read() {
      const all = Buffer.concat(chunks);
      const tail = all.subarray(Math.max(0, all.length - max));
      const omitted = dropped + all.length - tail.length;
      const text = tail.toString("utf8");
      return {
        output: omitted === 0 ? text : `[${omitted} earlier bytes omitted]\n${text}`,
        outputTruncated: omitted > 0,
      };
    },
  };
}

/** Stops the process tree we started, by the PID captured at spawn. */
function killTree(pid: number): void {
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/**
 * Runs a task's test command through the platform shell in the workspace, the way the task file
 * wrote it (`npm test` works on Windows too). Never rejects: a spawn failure is a failed run.
 */
export function runTestCommand(command: string, cwd: string, timeoutMs = TEST_TIMEOUT_MS): Promise<CommandResult> {
  const startedAt = Date.now();
  const tail = outputTail(MAX_OUTPUT_BYTES);
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      // Test runners that would otherwise watch for changes run once.
      env: childEnv({ CI: "true", FORCE_COLOR: "0" }),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) killTree(child.pid);
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => tail.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => tail.push(chunk));
    let settled = false;
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        command,
        exitCode: timedOut ? null : exitCode,
        timedOut,
        durationMs: Date.now() - startedAt,
        ...tail.read(),
      });
    };
    child.on("error", (error) => {
      tail.push(Buffer.from(`Could not start the test command: ${error.message}\n`));
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}
