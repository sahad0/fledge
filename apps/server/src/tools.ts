import { spawn, type SpawnOptions } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

import type { TerminalKind, ToolInfo } from "@fledge/core";

import { childEnv } from "./config.ts";

const isWindows = process.platform === "win32";

interface ToolSpec {
  readonly kind: TerminalKind;
  readonly label: string;
  readonly executable: string | null;
  readonly recorded: boolean;
}

export const TOOL_SPECS: ReadonlyArray<ToolSpec> = [
  { kind: "claude", label: "Claude Code", executable: "claude", recorded: true },
  // Codex and Gemini run in a terminal but their actions are not recorded yet: only the launch,
  // ground-truth file changes and commits are.
  { kind: "codex", label: "Codex CLI", executable: "codex", recorded: false },
  { kind: "gemini", label: "Gemini CLI", executable: "gemini", recorded: false },
  { kind: "shell", label: "Shell", executable: null, recorded: false },
];

/** Looks a command up on PATH the way the shell would, including PATHEXT on Windows. */
export function findExecutable(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const pathValue = env.PATH ?? env.Path ?? "";
  const extensions = isWindows
    ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((ext) => ext.length > 0)
    : [""];
  for (const dir of pathValue.split(delimiter)) {
    if (dir.length === 0) continue;
    for (const ext of extensions) {
      const candidate = join(dir, name + ext.toLowerCase());
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
      } catch {
        // Unreadable PATH entry.
      }
    }
  }
  return null;
}

/** The program and arguments to start `executable` with node-pty or child_process. */
export function launchCommand(
  executable: string,
  args: ReadonlyArray<string>,
): { file: string; args: string[] | string } {
  // A .cmd or .bat shim is not a program on Windows: cmd.exe has to run it. node-pty takes the
  // command line as one pre-quoted string there, which /s lets cmd.exe unwrap intact.
  if (isWindows && /\.(cmd|bat)$/i.test(executable)) {
    const quote = (value: string) => (/[\s"&|<>^()]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
    const line = [quote(executable), ...args.map(quote)].join(" ");
    return { file: process.env.ComSpec ?? "cmd.exe", args: `/d /s /c "${line}"` };
  }
  return { file: executable, args: [...args] };
}

export function defaultShell(): { file: string; args: string[] } {
  if (isWindows) {
    const pwsh = findExecutable("pwsh");
    return { file: pwsh ?? "powershell.exe", args: ["-NoLogo"] };
  }
  return { file: process.env.SHELL ?? "/bin/bash", args: ["-l"] };
}

function probeVersion(executable: string): Promise<string | null> {
  const { file, args } = launchCommand(executable, ["--version"]);
  return new Promise((resolve) => {
    const options: SpawnOptions = { env: childEnv(), windowsHide: true, stdio: ["ignore", "pipe", "ignore"] };
    // The cmd.exe form is already a quoted command line; pass it through untouched.
    const child =
      typeof args === "string"
        ? spawn(file, [args], { ...options, windowsVerbatimArguments: true })
        : spawn(file, args, options);
    let output = "";
    const timer = setTimeout(() => {
      child.kill();
      resolve(null);
    }, 15_000);
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const line = output.split(/\r?\n/).find((entry) => entry.trim().length > 0)?.trim() ?? null;
      resolve(code === 0 ? line : null);
    });
  });
}

let cache: { at: number; tools: ToolInfo[] } | null = null;
const CACHE_MS = 60_000;

/** Which agent CLIs are installed, with versions. Cached for a minute. */
export async function detectTools(): Promise<ToolInfo[]> {
  if (cache !== null && Date.now() - cache.at < CACHE_MS) return cache.tools;
  const tools = await Promise.all(
    TOOL_SPECS.map(async (spec): Promise<ToolInfo> => {
      if (spec.executable === null) {
        return { kind: spec.kind, label: spec.label, installed: true, version: null, recorded: spec.recorded };
      }
      const path = findExecutable(spec.executable);
      const version = path === null ? null : await probeVersion(path);
      return {
        kind: spec.kind,
        label: spec.label,
        installed: path !== null,
        version,
        recorded: spec.recorded,
      };
    }),
  );
  cache = { at: Date.now(), tools };
  return tools;
}
