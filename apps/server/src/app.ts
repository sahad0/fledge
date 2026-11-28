import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import type { ServerConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { createRequestHandler, makeRequestGuard } from "./http.ts";
import { createMcpEndpoint } from "./mcp.ts";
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
  close(): Promise<void>;
}

const newToken = () => randomBytes(32).toString("base64url");

export async function startServer(config: ServerConfig): Promise<RunningServer> {
  const store = new Store(openDatabase(join(config.home, "fledge.sqlite")));
  const terminals = new TerminalManager();
  const service = new FledgeService(config, store, terminals);
  const secrets = { uiToken: newToken(), mcpToken: config.mcpToken ?? newToken() };
  const mcp = createMcpEndpoint(service, config.version);

  let port = config.port;
  const getPort = () => port;
  const server = createServer(
    createRequestHandler({ config, service, secrets, getPort, handleMcp: mcp.handle }),
  );
  const sockets = createUpgradeHandler({ service, uiToken: secrets.uiToken, guard: makeRequestGuard(config, getPort) });
  server.on("upgrade", sockets.handleUpgrade);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // Loopback only: Fledge is local and never listens on a network interface.
    server.listen(config.port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  service.origin = origin;

  return {
    port,
    origin,
    uiToken: secrets.uiToken,
    mcpToken: secrets.mcpToken,
    uiUrl: `${config.uiOrigin ?? origin}/#token=${secrets.uiToken}`,
    service,
    async close() {
      terminals.killAll();
      sockets.close();
      await mcp.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}
