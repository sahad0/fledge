import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import type { ServerConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { createRequestHandler, makeRequestGuard } from "./http.ts";
import { createMcpEndpoint } from "./mcp.ts";
import type { RoomEngineOptions } from "./room/engine.ts";
import { FledgeService } from "./service.ts";
import { Store } from "./store.ts";
import { TerminalManager } from "./terminals.ts";
import { createUpgradeHandler } from "./ws.ts";

export interface RunningServer {
  readonly port: number;
  readonly origin: string;
  /** Bearer token for /api and /ws. Lives in memory only; a restart issues a new one. */
  readonly uiToken: string;
  readonly mcpToken: string;
  /** Link that opens the UI with the token in the fragment (never sent to a server). */
  readonly uiUrl: string;
  readonly service: FledgeService;
  /**
   * A one-use link (valid two minutes) that sends the browser on to `uiUrl`. Meant for a browser
   * Fledge starts: its command line, readable by local processes, then never holds the token.
   */
  launchUrl(): string;
  close(): Promise<void>;
}

export interface StartOptions {
  /** How many ports after `config.port` to try when it is taken; 0 tries only that one. */
  readonly portFallback?: number;
  /** When every port tried is taken, let the system pick a free one instead of failing. */
  readonly anyFreePort?: boolean;
  /** Room engine timings and fetch, for tests. */
  readonly room?: RoomEngineOptions;
}

const LAUNCH_CODE_MS = 2 * 60 * 1000;

function listen(server: Server, port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      if (error.code === "EADDRINUSE") resolve(false);
      else reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve(true);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    // Loopback only: Fledge is local and never listens on a network interface.
    server.listen(port, "127.0.0.1");
  });
}

const newToken = () => randomBytes(32).toString("base64url");

export async function startServer(config: ServerConfig, options: StartOptions = {}): Promise<RunningServer> {
  const store = new Store(openDatabase(join(config.home, "fledge.sqlite")));
  const terminals = new TerminalManager();
  const service = new FledgeService(config, store, terminals, options.room);
  const secrets = { uiToken: newToken(), mcpToken: config.mcpToken ?? newToken() };
  const mcp = createMcpEndpoint(service, config.version);

  let port = config.port;
  const getPort = () => port;
  const launchCodes = new Map<string, number>();
  const consumeLaunchCode = (code: string): string | null => {
    const expires = launchCodes.get(code);
    launchCodes.delete(code);
    return expires !== undefined && expires > Date.now() ? uiUrl : null;
  };
  let uiUrl = "";
  const server = createServer(
    createRequestHandler({ config, service, secrets, getPort, handleMcp: mcp.handle, consumeLaunchCode }),
  );
  const sockets = createUpgradeHandler({ service, uiToken: secrets.uiToken, guard: makeRequestGuard(config, getPort) });
  server.on("upgrade", sockets.handleUpgrade);

  const attempts = config.port === 0 ? 1 : 1 + Math.max(0, options.portFallback ?? 0);
  let listening = false;
  for (let attempt = 0; attempt < attempts && !listening; attempt += 1) {
    const candidate = config.port === 0 ? 0 : config.port + attempt;
    if (candidate > 65535) break;
    listening = await listen(server, candidate);
  }
  if (!listening && config.port !== 0 && options.anyFreePort === true) listening = await listen(server, 0);
  if (!listening) {
    service.room.close();
    terminals.killAll();
    await mcp.close();
    store.close();
    const last = Math.min(65535, config.port + attempts - 1);
    throw new Error(
      attempts === 1 ? `Port ${config.port} is already in use.` : `Ports ${config.port} to ${last} are all in use.`,
    );
  }
  port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  service.origin = origin;
  uiUrl = `${config.uiOrigin ?? origin}/#token=${secrets.uiToken}`;

  return {
    port,
    origin,
    uiToken: secrets.uiToken,
    mcpToken: secrets.mcpToken,
    uiUrl,
    service,
    launchUrl() {
      const now = Date.now();
      for (const [code, expires] of launchCodes) if (expires <= now) launchCodes.delete(code);
      const code = newToken();
      launchCodes.set(code, now + LAUNCH_CODE_MS);
      return `${origin}/launch/${code}`;
    },
    async close() {
      service.room.close();
      await terminals.closeAll();
      sockets.close();
      await mcp.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}
