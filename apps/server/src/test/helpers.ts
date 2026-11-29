import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { wsProtocols } from "@fledge/core";
import WebSocket from "ws";

import { createDemoWorkspace } from "../../../../scripts/create-demo-workspace.ts";
import { startServer, type RunningServer, type StartOptions } from "../app.ts";
import { configFromEnv, type ServerConfig } from "../config.ts";

export interface TestServer {
  readonly server: RunningServer;
  readonly dir: string;
  api<T = any>(method: string, path: string, body?: unknown, token?: string | null): Promise<{ status: number; json: T }>;
  cleanup(): Promise<void>;
}

/** A server on a random port with its own FLEDGE_HOME under a fresh temp folder. */
export async function startTestServer(overrides: Partial<ServerConfig> = {}, options: StartOptions = {}): Promise<TestServer> {
  const dir = mkdtempSync(join(tmpdir(), "fledge-test-"));
  const config = configFromEnv({ FLEDGE_HOME: join(dir, "home"), FLEDGE_PRACTICE_DIR: join(dir, "practice") }, []);
  const server = await startServer({ ...config, port: 0, ...overrides }, options);
  return {
    server,
    dir,
    async api(method, path, body, token = server.uiToken) {
      const response = await fetch(`${server.origin}${path}`, {
        method,
        headers: {
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, json: text === "" ? undefined : JSON.parse(text) };
    },
    async cleanup() {
      await server.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

export function demoWorkspace(dir: string): Promise<string> {
  return createDemoWorkspace(join(dir, "workspace"));
}

export function gitCommitAll(cwd: string, message: string): void {
  const identity = ["-c", "user.name=Fledge test", "-c", "user.email=test@fledge.invalid", "-c", "commit.gpgsign=false"];
  execFileSync("git", [...identity, "add", "-A"], { cwd, stdio: "ignore" });
  execFileSync("git", [...identity, "commit", "--quiet", "-m", message], { cwd, stdio: "ignore" });
}

/** A WebSocket client that records every JSON message and can wait for one matching a predicate. */
export async function openSocket(url: string, token: string) {
  const socket = new WebSocket(url, wsProtocols(token));
  const messages: any[] = [];
  const waiters: Array<{ match: (message: any) => boolean; resolve: (message: any) => void }> = [];
  socket.on("message", (raw) => {
    const message = JSON.parse(String(raw));
    messages.push(message);
    for (const waiter of [...waiters]) {
      if (waiter.match(message)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(message);
      }
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  return {
    socket,
    messages,
    waitFor(match: (message: any) => boolean, timeoutMs = 20_000): Promise<any> {
      const found = messages.find(match);
      if (found !== undefined) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timed out waiting for a socket message")), timeoutMs);
        waiters.push({
          match,
          resolve: (message) => {
            clearTimeout(timer);
            resolve(message);
          },
        });
      });
    },
    close() {
      socket.close();
    },
  };
}
