// The desktop app starts the server on 4317 (or FLEDGE_PORT), tries the next ports like
// `pnpm start`, and takes any free port when those are all busy.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { startServer } from "../../server/src/app.ts";
import { configFromEnv } from "../../server/src/config.ts";

const listen = (port: number) =>
  new Promise<Server | null>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(null));
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

/** Occupies `count` consecutive ports and returns the first one. */
async function occupy(count: number): Promise<{ first: number; servers: Server[] }> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const first = await listen(0);
    if (first === null) continue;
    const port = (first.address() as { port: number }).port;
    const servers = [first];
    for (let offset = 1; offset < count; offset += 1) {
      const next = port + offset <= 65535 ? await listen(port + offset) : null;
      if (next === null) break;
      servers.push(next);
    }
    if (servers.length === count) return { first: port, servers };
    await Promise.all(servers.map(close));
  }
  throw new Error("could not find free consecutive ports");
}

describe("port choice", () => {
  const dir = mkdtempSync(join(tmpdir(), "fledge-desktop-port-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  const config = (port: number, name: string) =>
    configFromEnv({ FLEDGE_HOME: join(dir, name), FLEDGE_PRACTICE_DIR: join(dir, "practice"), FLEDGE_PORT: String(port) }, [], {
      webDist: null,
      tasksDir: join(dir, "tasks"),
      version: "9.9.9",
    });

  it("takes the next port when the first is busy, and any free port when all tried are", async () => {
    const { first, servers } = await occupy(3);
    try {
      await expect(startServer(config(first, "a"), { portFallback: 2 })).rejects.toThrow(/all in use/);

      const fallback = await startServer(config(first, "b"), { portFallback: 2, anyFreePort: true });
      try {
        expect(fallback.port).not.toBe(first);
        expect(fallback.port).not.toBe(first + 1);
        expect(fallback.port).not.toBe(first + 2);
        const health = await (await fetch(`${fallback.origin}/api/health`)).json();
        expect(health).toMatchObject({ ok: true, version: "9.9.9" });
      } finally {
        await fallback.close();
      }

      await close(servers[1]!);
      const next = await startServer(config(first, "c"), { portFallback: 2, anyFreePort: true });
      try {
        expect(next.port).toBe(first + 1);
      } finally {
        await next.close();
      }
    } finally {
      await Promise.all(servers.filter((server) => server.listening).map(close));
    }
  });

  it("uses the locations it is given instead of the repository's", () => {
    const own = config(0, "d");
    expect(own.webDist).toBeNull();
    expect(own.tasksDir).toBe(join(dir, "tasks"));
    const repo = configFromEnv({ FLEDGE_HOME: join(dir, "e") }, []);
    expect(repo.webDist).toMatch(/apps[\\/]web[\\/]dist$/);
    expect(repo.tasksDir).toMatch(/examples[\\/]tasks$/);
    expect(repo.version).toBe("0.0.0");
  });
});
