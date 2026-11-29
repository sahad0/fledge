// The real Python rooms service (fledge-cloud) against the real Fledge server as the candidate.
// Starts the service with `uv run fledge-cloud serve` on a free port and a temporary data folder,
// creates an organisation and an admin with its CLI, creates an interview through its staff API,
// and drives an interviewer over a WebSocket. Skipped unless FLEDGE_CLOUD_DIR names a checkout.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ROOM_WS_PROTOCOL, type FledgeEvent, type ReportBundle, type RoomView } from "@fledge/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";

import { startTestServer, type TestServer } from "../test/helpers.ts";

const CLOUD_DIR = process.env.FLEDGE_CLOUD_DIR;
const UV = process.env.FLEDGE_UV ?? "uv";
const PASSWORD = "integration-test-password-1";

if (CLOUD_DIR === undefined) {
  console.info("cloud.integration.test.ts: skipped. Set FLEDGE_CLOUD_DIR to a fledge-cloud checkout (with uv on PATH) to run it against the real rooms service.");
}

/** The environment for the service: ours minus agent variables, plus its settings. */
function serviceEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    const upper = key.toUpperCase();
    if (upper.startsWith("CLAUDE") || upper.startsWith("ANTHROPIC") || upper.startsWith("FLEDGE_") || upper === "DATABASE_URL") continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as { port: number };
        server.close(() => resolve(port));
      });
    });
    if (port < 4317 || port > 4340) return port;
  }
}

async function until<T>(read: () => T | Promise<T>, ok: (value: T) => boolean, what: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value).slice(0, 1500)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * A WebSocket relay on loopback between the clients and the service (FLEDGE_WS_URL points here), so
 * a test can cut a connection exactly as a chosen candidate frame passes: that frame and everything
 * after it on that connection is lost, as when a network fails.
 */
class CuttingRelay {
  dropWhen: ((message: { type: string; body: any }) => boolean) | null = null;
  readonly dropped: Array<{ type: string }> = [];
  #wss!: WebSocketServer;
  port = 0;

  async start(upstream: string): Promise<this> {
    this.#wss = new WebSocketServer({ host: "127.0.0.1", port: 0, handleProtocols: (protocols) => (protocols.has(ROOM_WS_PROTOCOL) ? ROOM_WS_PROTOCOL : false) });
    await new Promise<void>((resolve) => this.#wss.once("listening", () => resolve()));
    this.port = (this.#wss.address() as { port: number }).port;
    this.#wss.on("connection", (client) => {
      const server = new WebSocket(upstream, ROOM_WS_PROTOCOL);
      const pending: string[] = [];
      let cut = false;
      const kill = () => {
        cut = true;
        client.terminate();
        server.terminate();
      };
      server.on("open", () => pending.splice(0).forEach((text) => server.send(text)));
      server.on("message", (data) => !cut && client.send(String(data)));
      server.on("close", () => !cut && client.close());
      server.on("error", () => kill());
      client.on("message", (data) => {
        if (cut) return;
        const text = String(data);
        const message = JSON.parse(text);
        if (this.dropWhen !== null && this.dropWhen(message)) {
          this.dropWhen = null;
          this.dropped.push(message);
          kill();
          return;
        }
        if (server.readyState === WebSocket.OPEN) server.send(text);
        else pending.push(text);
      });
      client.on("close", () => !cut && server.close());
    });
    return this;
  }
  close(): void {
    for (const client of this.#wss.clients) client.terminate();
    this.#wss.close();
  }
}

/** An interviewer's browser, reduced to a WebSocket. */
class Interviewer {
  readonly messages: Array<{ type: string; body: any }> = [];
  #socket!: WebSocket;
  #id = 0;

  async connect(wsUrl: string, token: string): Promise<void> {
    this.#socket = new WebSocket(wsUrl, ROOM_WS_PROTOCOL);
    this.#socket.on("message", (data) => {
      const message = JSON.parse(String(data));
      this.messages.push(message);
      if (message.type === "ping") this.send("pong", { serverTime: message.body.serverTime, clientTime: new Date().toISOString() });
    });
    await new Promise<void>((resolve, reject) => {
      this.#socket.once("open", () => resolve());
      this.#socket.once("error", reject);
    });
    this.send("hello", { protocol: 1, role: "interviewer", token, client: { name: "integration-test", version: "1" } });
  }
  send(type: string, body: unknown): void {
    this.#socket.send(JSON.stringify({ v: 1, type, id: `i${++this.#id}`, body }));
  }
  waitFor(match: (message: { type: string; body: any }) => boolean, what: string) {
    return until(() => this.messages.find(match), (found) => found !== undefined, what) as Promise<{ type: string; body: any }>;
  }
  feed(): FledgeEvent[] {
    return this.messages.filter((message) => message.type === "feed").flatMap((message) => message.body.events);
  }
  close(): void {
    this.#socket?.close();
  }
}

describe.skipIf(CLOUD_DIR === undefined)("a whole interview against the real fledge-cloud service", () => {
  let dataDir: string;
  let service: ChildProcess | null = null;
  let origin: string;
  let env: NodeJS.ProcessEnv;
  let serviceLog = "";
  let t: TestServer;
  let staff: { cookie: string; csrf: string; userId: string };
  const interviewer = new Interviewer();
  let relay: CuttingRelay;

  const staffApi = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: {
        cookie: staff.cookie,
        "x-csrf-token": staff.csrf,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, json: text === "" ? undefined : JSON.parse(text) };
  };

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "fledge-cloud-it-"));
    const port = await freePort();
    relay = await new CuttingRelay().start(`ws://127.0.0.1:${port}/v1/room`);
    origin = `http://127.0.0.1:${port}`;
    env = serviceEnv({
      FLEDGE_DATA_DIR: dataDir,
      FLEDGE_PUBLIC_ORIGIN: origin,
      FLEDGE_COOKIE_SECURE: "false",
      FLEDGE_ADMIN_PASSWORD: PASSWORD,
      FLEDGE_SERVICE_NAME: "Fledge Rooms (integration test)",
      FLEDGE_WS_URL: `ws://127.0.0.1:${relay.port}/v1/room`,
    });
    // --no-sync: run the checkout's environment as it is, never change it.
    const created = spawnSync(UV, ["run", "--no-sync", "fledge-cloud", "create-org", "--name", "Acme Robotics Ltd", "--admin-email", "dana@acme.test", "--admin-name", "Dana Okafor"], {
      cwd: CLOUD_DIR,
      env,
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(created.status, `${created.stdout}\n${created.stderr}`).toBe(0);
    // The service creates interviews only for verified companies. Verify this one the way an
    // operator would by hand, so the candidate's consent request carries a real statement.
    const orgId = /\borg_[A-Za-z0-9]+/.exec(created.stdout)?.[0];
    expect(orgId, created.stdout).toBeDefined();
    const verified = spawnSync(
      UV,
      ["run", "--no-sync", "fledge-cloud", "verify-org", "--org", orgId!, "--domain", "acme-robotics.example", "--reason", "integration test"],
      { cwd: CLOUD_DIR, env, encoding: "utf8", timeout: 120_000 },
    );
    expect(verified.status, `${verified.stdout}\n${verified.stderr}`).toBe(0);
    service = spawn(UV, ["run", "--no-sync", "fledge-cloud", "serve", "--port", String(port)], { cwd: CLOUD_DIR, env, stdio: ["ignore", "pipe", "pipe"] });
    service.stdout!.on("data", (chunk) => (serviceLog += String(chunk)));
    service.stderr!.on("data", (chunk) => (serviceLog += String(chunk)));
    await until(
      async () => fetch(`${origin}/healthz`).then((r) => r.status, () => 0),
      (status) => status === 200,
      "the service to start",
      60_000,
    ).catch((error) => {
      throw new Error(`${(error as Error).message}\n${serviceLog}`);
    });

    const login = await fetch(`${origin}/v1/staff/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "dana@acme.test", password: PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
    const signedIn = (await login.json()) as { user: { id: string }; csrfToken: string };
    staff = { cookie, csrf: signedIn.csrfToken, userId: signedIn.user.id };

    t = await startTestServer({}, { room: { backoffMs: [200, 400], jitter: 0 } });
  }, 180_000);

  afterAll(async () => {
    interviewer.close();
    relay?.close();
    await t?.cleanup();
    if (service !== null && service.exitCode === null) {
      // uv starts the service as a child; end the whole tree.
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(service.pid), "/t", "/f"], { stdio: "ignore" });
      else service.kill("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }, 60_000);

  it("joins, consents, streams, answers the interviewer, ends and verifies", async () => {
    const created = await staffApi("POST", "/v1/staff/interviews", {
      title: "Fix the refund rounding bug",
      taskSummary: "Refunds over 100 are off by a penny. Find out why and fix it, with a test.",
      timeLimitMinutes: 45,
      retentionDays: 30,
      agentPolicy: { summary: "Any coding agent you would use at work.", allowed: null },
      workspaceFiles: true,
      attendees: [{ userId: staff.userId, role: "interviewer" }],
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const interviewId = created.json.interview.id as string;
    const code = created.json.joinCode as string;
    const minted = await staffApi("POST", `/v1/staff/interviews/${interviewId}/room-tokens`, {});
    expect(minted.status, JSON.stringify(minted.json)).toBe(201);
    expect(minted.json.wsUrl).toBe(`ws://127.0.0.1:${relay.port}/v1/room`);
    await interviewer.connect(minted.json.wsUrl, minted.json.token);
    await interviewer.waitFor((m) => m.type === "welcome", "the interviewer's welcome");

    // The candidate joins with the code as typed, through this service.
    const joined = await t.api("POST", "/api/room/join", { code: code.toLowerCase().replaceAll("-", " "), displayName: "Sam Rivera", service: origin });
    expect(joined.status, JSON.stringify(joined.json)).toBe(200);
    const view = () => t.server.service.room.view();
    const waiting = await until(view, (v) => v.phase === "waiting", "the waiting room");
    expect(waiting.company).toEqual({ name: "Acme Robotics Ltd" });
    expect(waiting.roster).toBeNull();

    const entry = await interviewer.waitFor((m) => m.type === "waiting" && m.body.entries.length === 1, "the candidate in the waiting room");
    interviewer.send("admit", { participantId: entry.body.entries[0].participantId });
    const asked = await until(view, (v) => v.consent?.descriptor !== null && v.consent !== null, "the consent request");
    expect(asked.consent!.refused, asked.consent!.refused ?? "").toBeNull();
    expect(asked.consent!.descriptor!.service.origin).toBe(origin.replace("http://", "https://"));
    expect(asked.consent!.descriptor!.participants.map((p) => p.displayName)).toEqual(["Sam Rivera", "Dana Okafor"]);
    expect(asked.consent!.descriptor!.company).toMatchObject({
      name: "Acme Robotics Ltd",
      verification: { status: "verified", method: "manual", domain: "acme-robotics.example" },
    });
    // Nothing of a session yet: there is none.
    expect(interviewer.feed()).toEqual([]);

    const live = await t.api("POST", "/api/room/consent", { descriptorHash: asked.consent!.descriptorHash });
    expect(live.status, JSON.stringify(live.json)).toBe(200);
    const sessionId = live.json.session.id as string;
    await interviewer.waitFor((m) => m.type === "consent.status" && m.body.status === "given", "consent given");
    await until(() => interviewer.feed().map((e) => e.type), (types) => types.includes("room.joined"), "seq 0 and 1 in the feed");

    // Work, and what the interviewer can do.
    await t.api("PUT", `/api/sessions/${sessionId}/files/content`, { path: "src/refunds.js", content: "export const refund = (x) => Math.round(x * 100) / 100;\n" });
    interviewer.send("question.drop", { text: "Why not a decimal library?" });
    interviewer.send("snippet.drop", { text: "assert.equal(refund(100.05), 100.05);", language: "js" });
    interviewer.send("timer.set", { endsAt: new Date(Date.now() + 45 * 60_000).toISOString() });
    await until(view, (v) => v.questions.length === 1 && v.snippets.length === 1 && v.timer !== null, "question, snippet and timer");
    interviewer.send("files.list.get", {});
    const list = await interviewer.waitFor((m) => m.type === "files.list.result", "the file list");
    expect(list.body.status).toBe("ok");
    expect(list.body.entries.map((e: { path: string }) => e.path)).toEqual(expect.arrayContaining(["fledge.task.json", "src/refunds.js"]));
    interviewer.send("files.read.get", { path: "src/refunds.js" });
    const read = await interviewer.waitFor((m) => m.type === "files.read.result", "a file");
    expect(read.body).toMatchObject({ status: "ok", content: expect.stringContaining("Math.round") });

    // Pause: the interviewer sees that work goes on, not what it is.
    await t.api("POST", "/api/room/pause");
    await interviewer.waitFor((m) => m.type === "state" && m.body.state === "paused", "the paused state");
    const before = interviewer.feed().length;
    await t.api("PUT", `/api/sessions/${sessionId}/files/content`, { path: "src/paused.js", content: "// written while paused\n" });
    await until(() => t.server.service.room.view().witness, (w) => w !== null && w.receiptsThroughSeq === w.lastSeq, "the paused digest witnessed");
    expect(interviewer.feed().length).toBe(before);
    expect(JSON.stringify(interviewer.messages)).not.toContain("written while paused");
    await t.api("POST", "/api/room/resume");
    await until(() => interviewer.feed().map((e) => e.type), (types) => types.includes("room.resumed"), "the backlog after resume");
    expect(JSON.stringify(interviewer.feed())).toContain("written while paused");

    // Pause again, and lose share.resume and the backlog with the connection right after Resume.
    // The paused content must still reach the service once the app has reconnected.
    await t.api("POST", "/api/room/pause");
    await interviewer.waitFor((m) => m.type === "state" && m.body.state === "paused" && interviewer.messages.filter((x) => x.type === "state" && x.body.state === "paused").length === 2, "the second pause");
    const secondPaused = await t.api("PUT", `/api/sessions/${sessionId}/files/content`, { path: "src/second.js", content: "// second pause\n" });
    await until(() => t.server.service.room.view().witness, (w) => w !== null && w.receiptsThroughSeq === w.lastSeq, "the second paused digest witnessed");
    relay.dropWhen = (message) => message.type === "share.resume";
    const resumedAt = new Date().toISOString();
    await t.api("POST", "/api/room/resume");
    await until(() => relay.dropped.length, (n) => n === 1, "the cut at resume");
    await until(() => interviewer.feed().map((e) => e.seq), (seqs) => seqs.includes(secondPaused.json.seq), "the second backlog after reconnecting");

    // The interviewer ends it; the candidate's app closes the log and gets the certificate.
    interviewer.send("room.end", {});
    const ended = await until(view, (v: RoomView) => v.phase === "ended", "the end", 60_000);
    expect(ended.ended).toMatchObject({ reason: "interviewer_ended" });
    expect(ended.witness!.certificate).toMatchObject({ status: "complete" });
    const events = t.server.service.store.allEvents(sessionId);
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(["session.start", "room.joined", "file.edit", "room.question", "room.snippet", "room.timer", "room.file_viewed", "room.paused", "room.resumed", "room.ended", "session.end"]),
    );
    expect(events.slice(0, 2).map((e) => e.type)).toEqual(["session.start", "room.joined"]);

    // The report says plainly that a service this copy does not know signed it.
    const report = (await t.api("GET", `/api/sessions/${sessionId}/report`)).json;
    expect(report.trust.level).toBe("witnessed-unknown-service");
    expect(report.trust.signedBy).toEqual({ service: "Fledge Rooms (integration test)", pinned: false, origin });
    const bundle = (await t.api("GET", `/api/sessions/${sessionId}/bundle`)).json as ReportBundle;
    const opened = (await t.api("POST", "/api/bundles/inspect", bundle)).json;
    expect(opened.verified).toMatchObject({ chainOk: true, reportMatches: true });
    expect(opened.report.trust.level).toBe("witnessed-unknown-service");
    // No content was lost to the cut, and the second pause ended when the service heard share.resume again.
    expect(bundle.witness!.certificate!.digestOnly).toEqual([]);
    expect(report.trust.caveats.join("\n")).not.toMatch(/never received the content/);
    expect(bundle.witness!.certificate!.pauses).toHaveLength(2);
    expect(bundle.witness!.certificate!.pauses[1]!.endedAt! > resumedAt).toBe(true);
    expect(bundle.witness!.certificate!.disconnects.length).toBeGreaterThanOrEqual(1);

    // The service's own copy of the witness is the bundle's, receipt for receipt.
    const served = await staffApi("GET", `/v1/staff/interviews/${interviewId}/witness`);
    expect(served.status).toBe(200);
    expect(served.json.receipts).toEqual(bundle.witness!.receipts);
    expect(served.json.certificate).toEqual(bundle.witness!.certificate);
  }, 180_000);
});
