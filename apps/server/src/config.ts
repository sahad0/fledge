import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { DEFAULT_PORT } from "@fledge/core";

export interface ServerConfig {
  /** Holds fledge.sqlite and per-session hook settings. */
  readonly home: string;
  /** 0 picks a free port (tests). */
  readonly port: number;
  /** Origin the printed UI link points at; the server's own origin when unset. */
  readonly uiOrigin: string | null;
  /** Browser origins allowed besides the server's own, such as the Vite dev server. */
  readonly extraOrigins: ReadonlyArray<string>;
  /** Fixed MCP token so outside clients keep working across restarts; random when unset. */
  readonly mcpToken: string | null;
  /** Built web UI to serve at `/`, when present. */
  readonly webDist: string | null;
  /** The practice task library: one folder per task, each with a fledge.task.json. */
  readonly tasksDir: string;
  /** Parent of the practice workspaces Fledge creates; nothing else is written there. */
  readonly practiceDir: string;
  readonly version: string;
  /**
   * The live rooms service to join interviews through (`FLEDGE_ROOM_SERVICE`, an origin). Null by
   * default: then a join must name its service, and nothing about rooms contacts any host until
   * the user starts a join.
   */
  readonly roomService: string | null;
}

const DEV_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];

function argValue(argv: ReadonlyArray<string>, name: string): string | undefined {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

/**
 * Where a host that ships Fledge differently (the desktop app) keeps its files. Unset fields
 * default to their places in this repository.
 */
export interface ConfigLocations {
  readonly webDist?: string | null;
  readonly tasksDir?: string;
  readonly version?: string;
}

export function configFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  argv: ReadonlyArray<string> = process.argv.slice(2),
  locations: ConfigLocations = {},
): ServerConfig {
  const port = Number(argValue(argv, "--port") ?? env.FLEDGE_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${String(port)}`);
  }
  const uiOrigin = argValue(argv, "--ui-origin") ?? env.FLEDGE_UI_ORIGIN ?? null;
  const extra = (env.FLEDGE_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  return {
    home: resolve(env.FLEDGE_HOME ?? join(homedir(), ".fledge")),
    port,
    uiOrigin,
    extraOrigins: [...DEV_ORIGINS, ...extra, ...(uiOrigin === null ? [] : [uiOrigin])],
    mcpToken: env.FLEDGE_MCP_TOKEN?.trim() || null,
    webDist: locations.webDist !== undefined ? locations.webDist : resolve(import.meta.dirname, "../../web/dist"),
    tasksDir: locations.tasksDir ?? resolve(import.meta.dirname, "../../../examples/tasks"),
    practiceDir: resolve(env.FLEDGE_PRACTICE_DIR ?? join(homedir(), "Fledge", "practice")),
    version: locations.version ?? "0.0.0",
    roomService: env.FLEDGE_ROOM_SERVICE?.trim() || null,
  };
}

/**
 * The environment for every process Fledge starts (terminals, tests, git, version probes). It
 * drops FLEDGE_* variables so an assessed agent can never read a UI or MCP token from its env.
 */
export function childEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || key.toUpperCase().startsWith("FLEDGE_")) continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}
