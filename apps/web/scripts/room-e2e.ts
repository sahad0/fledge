// A whole live interview driven through the real UI, for looking at the room screens:
// the real rooms service (fledge-cloud) with a temporary data folder, the real Fledge server with
// a scratch FLEDGE_HOME on free ports, a simulated interviewer (and two colleagues) over
// WebSockets, and Edge driven by playwright-core. Saves screenshots at a normal and a narrow width.
//
//   pnpm --filter @fledge/web build
//   pnpm --filter @fledge/web room:e2e --cloud <fledge-cloud checkout> --out <screenshot folder> [--uv <uv.exe>]
//
// Uses the installed Microsoft Edge (playwright-core, channel msedge); nothing is downloaded.
//
// Nothing outside the temporary folders is written; every process it starts is stopped at the end.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { chromium, type Page } from "playwright-core";

const arg = (name: string, fallback?: string): string => {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : fallback;
  if (value === undefined) throw new Error(`${name} is required`);
  return value;
};

const REPO = resolve(import.meta.dirname, "../../..");
const CLOUD = arg("--cloud");
const OUT = resolve(arg("--out"));
const UV = arg("--uv", "uv");
const PASSWORD = "room-e2e-password-1";
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 760, height: 900 };

const log = (...parts: unknown[]) => console.log(`[e2e ${new Date().toISOString().slice(11, 19)}]`, ...parts);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function until<T>(read: () => T | Promise<T>, ok: (value: T) => boolean, what: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value)?.slice(0, 800)}`);
    await sleep(100);
  }
}

async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((done, fail) => {
      const server = createServer();
      server.once("error", fail);
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as { port: number };
        server.close(() => done(port));
      });
    });
    if (port < 4317 || port > 4340) return port;
  }
}

/** Our environment without agent variables, Fledge's own settings or a database URL. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    const upper = key.toUpperCase();
    if (upper.startsWith("CLAUDE") || upper.startsWith("ANTHROPIC") || upper.startsWith("FLEDGE_") || upper === "DATABASE_URL") continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

/** A TCP relay in front of the service's WebSocket port, so the candidate's connection can be cut. */
class Relay {
  readonly #sockets = new Set<Socket>();
  #refuseUntil = 0;
  #server: Server | null = null;

  async start(port: number, target: number): Promise<void> {
    this.#server = createServer((client) => {
      if (Date.now() < this.#refuseUntil) {
        client.destroy();
        return;
      }
      const upstream = connect(target, "127.0.0.1");
      for (const socket of [client, upstream]) {
        this.#sockets.add(socket);
        socket.on("close", () => this.#sockets.delete(socket));
        socket.on("error", () => socket.destroy());
      }
      client.pipe(upstream);
      upstream.pipe(client);
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => client.destroy());
    });
    await new Promise<void>((done) => this.#server!.listen(port, "127.0.0.1", done));
  }

  /** Drops every connection and refuses new ones for `ms`. */
  cut(ms: number): void {
    this.#refuseUntil = Date.now() + ms;
    for (const socket of this.#sockets) socket.destroy();
  }

  close(): void {
    for (const socket of this.#sockets) socket.destroy();
    this.#server?.close();
  }
}

/** A staff member's browser, reduced to a WebSocket. */
class Staff {
  readonly messages: Array<{ type: string; body: any }> = [];
  #socket!: WebSocket;
  #id = 0;
  readonly name: string;
  readonly role: string;
  constructor(name: string, role = "interviewer") {
    this.name = name;
    this.role = role;
  }

  async connect(wsUrl: string, token: string): Promise<void> {
    this.#socket = new WebSocket(wsUrl, "fledge.room.v1");
    this.#socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      this.messages.push(message);
      if (message.type === "ping") this.send("pong", { serverTime: message.body.serverTime, clientTime: new Date().toISOString() });
    });
    await new Promise<void>((done, fail) => {
      this.#socket.addEventListener("open", () => done(), { once: true });
      this.#socket.addEventListener("error", () => fail(new Error(`${this.name} could not connect`)), { once: true });
    });
    this.send("hello", { protocol: 1, role: this.role, token, client: { name: "room-e2e", version: "1" } });
    await this.waitFor((m) => m.type === "welcome", `${this.name}'s welcome`);
  }
  send(type: string, body: unknown): void {
    this.#socket.send(JSON.stringify({ v: 1, type, id: `s${++this.#id}`, body }));
  }
  waitFor(match: (message: { type: string; body: any }) => boolean, what: string, timeoutMs = 30_000) {
    return until(() => this.messages.find(match), (found) => found !== undefined, what, timeoutMs) as Promise<{ type: string; body: any }>;
  }
  close(): void {
    this.#socket?.close();
  }
}

const children: ChildProcess[] = [];
function stopTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
  else child.kill("SIGTERM");
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), "fledge-room-e2e-"));
  const dataDir = join(scratch, "cloud-data");
  const home = join(scratch, "fledge-home");
  const practice = join(scratch, "practice");
  for (const dir of [dataDir, home, practice]) mkdirSync(dir, { recursive: true });
  const relay = new Relay();
  const staff: Staff[] = [];
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  let fledge: ChildProcess | null = null;
  const findings: string[] = [];

  try {
    const servicePort = await freePort();
    const relayPort = await freePort();
    const fledgePort = await freePort();
    const origin = `http://127.0.0.1:${servicePort}`;
    log("ports", { service: servicePort, relay: relayPort, fledge: fledgePort, scratch });

    // The rooms service. Its candidate WebSocket URL points at the relay; staff connect directly.
    await relay.start(relayPort, servicePort);
    const cloudEnv = cleanEnv({
      FLEDGE_DATA_DIR: dataDir,
      FLEDGE_PUBLIC_ORIGIN: origin,
      FLEDGE_WS_URL: `ws://127.0.0.1:${relayPort}/v1/room`,
      FLEDGE_COOKIE_SECURE: "false",
      FLEDGE_ADMIN_PASSWORD: PASSWORD,
      FLEDGE_SERVICE_NAME: "Acme Rooms (local test)",
    });
    const created = spawnSync(UV, ["run", "--no-sync", "fledge-cloud", "create-org", "--name", "Acme Robotics Ltd", "--admin-email", "dana@acme.test", "--admin-name", "Dana Okafor"], {
      cwd: CLOUD,
      env: cloudEnv,
      encoding: "utf8",
      timeout: 120_000,
    });
    if (created.status !== 0) throw new Error(`create-org failed:\n${created.stdout}\n${created.stderr}`);
    let serviceLog = "";
    const service = spawn(UV, ["run", "--no-sync", "fledge-cloud", "serve", "--port", String(servicePort)], { cwd: CLOUD, env: cloudEnv, stdio: ["ignore", "pipe", "pipe"] });
    children.push(service);
    service.stdout!.on("data", (chunk) => (serviceLog += String(chunk)));
    service.stderr!.on("data", (chunk) => (serviceLog += String(chunk)));
    await until(() => fetch(`${origin}/healthz`).then((r) => r.status, () => 0), (status) => status === 200, "the service", 60_000);
    log("service up");

    const login = async (email: string, password: string) => {
      const response = await fetch(`${origin}/v1/staff/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
      if (response.status !== 200) throw new Error(`login ${email}: ${response.status} ${await response.text()}`);
      const body = (await response.json()) as { user: { id: string }; csrfToken: string };
      return { cookie: (response.headers.get("set-cookie") ?? "").split(";")[0]!, csrf: body.csrfToken, userId: body.user.id };
    };
    const api = (who: { cookie: string; csrf: string }) => async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`${origin}${path}`, {
        method,
        headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, json: text === "" ? undefined : JSON.parse(text) };
    };
    const dana = await login("dana@acme.test", PASSWORD);
    const danaApi = api(dana);
    const colleague = async (email: string, displayName: string) => {
      const made = await danaApi("POST", "/v1/staff/users", { email, displayName, role: "interviewer", password: PASSWORD });
      if (made.status !== 201) throw new Error(`user ${email}: ${JSON.stringify(made.json)}`);
      return { ...(await login(email, PASSWORD)), userId: made.json.id as string };
    };
    const lee = await colleague("lee@acme.test", "Lee Park");
    const priya = await colleague("priya@acme.test", "Priya Shah-Lindqvist");

    const interview = await danaApi("POST", "/v1/staff/interviews", {
      title: "Fix the refund rounding bug",
      taskSummary:
        "Refunds over 100 are off by a penny. Find out why and fix it, with a test that would have caught it.\n\nKeep the public function's signature; other services call it.",
      timeLimitMinutes: 45,
      retentionDays: 30,
      agentPolicy: { summary: "Any coding agent you would use at work. Tell us which one you used.", allowed: null },
      workspaceFiles: true,
      attendees: [
        { userId: dana.userId, role: "interviewer" },
        { userId: lee.userId, role: "observer" },
        { userId: priya.userId, role: "interviewer" },
      ],
    });
    if (interview.status !== 201) throw new Error(`interview: ${JSON.stringify(interview.json)}`);
    const interviewId = interview.json.interview.id as string;
    const code = interview.json.joinCode as string;
    log("interview", interviewId, code);
    const tokenFor = async (who: { cookie: string; csrf: string }) => {
      const minted = await api(who)("POST", `/v1/staff/interviews/${interviewId}/room-tokens`, {});
      if (minted.status !== 201) throw new Error(`token: ${JSON.stringify(minted.json)}`);
      return { token: minted.json.token as string, wsUrl: `ws://127.0.0.1:${servicePort}/v1/room` };
    };

    // The Fledge server, with a scratch home and practice folder, and the service as its default.
    const fledgeEnv = cleanEnv({ FLEDGE_HOME: home, FLEDGE_PRACTICE_DIR: practice, FLEDGE_ROOM_SERVICE: origin });
    fledge = spawn(process.execPath, [join(REPO, "apps/server/src/main.ts"), "--port", String(fledgePort), "--no-open"], {
      cwd: REPO,
      env: fledgeEnv,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    children.push(fledge);
    let fledgeLog = "";
    fledge.stdout!.on("data", (chunk) => (fledgeLog += String(chunk)));
    fledge.stderr!.on("data", (chunk) => (fledgeLog += String(chunk)));
    const uiUrl = await until(() => /Open (http\S+)/.exec(fledgeLog)?.[1] ?? null, (url) => url !== null, "the Fledge server", 60_000);
    const fledgeOrigin = new URL(uiUrl!).origin;
    const uiToken = new URL(uiUrl!).hash.replace("#token=", "");
    const fledgeApi = async (path: string) => (await fetch(`${fledgeOrigin}${path}`, { headers: { authorization: `Bearer ${uiToken}` } })).json() as Promise<any>;
    log("fledge up", fledgeOrigin);

    browser = await chromium.launch({ channel: "msedge", headless: true });
    const context = await browser.newContext({ viewport: WIDE });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: fledgeOrigin });
    const page = await context.newPage();
    page.on("pageerror", (error) => findings.push(`page error: ${error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error") findings.push(`console error: ${message.text()}`);
    });

    // Panes scroll inside the page, so a "full" shot makes the window as tall as the tallest one.
    const tallest = () =>
      page.evaluate(() => Math.max(...[...document.querySelectorAll("main, [role=tabpanel]")].map((element) => element.scrollHeight + element.getBoundingClientRect().top)));
    const toTop = () => page.evaluate(() => document.querySelectorAll("main, [role=tabpanel], aside div").forEach((element) => (element.scrollTop = 0)));
    const shoot = async (name: string, options: { fullPage?: boolean; both?: boolean; narrow?: () => Promise<void>; afterNarrow?: () => Promise<void> } = {}) => {
      const both = options.both ?? true;
      for (const [label, size] of [["wide", WIDE], ...(both ? [["narrow", NARROW]] : [])] as const) {
        await page.setViewportSize(size);
        await sleep(300);
        if (label === "narrow" && options.narrow) await options.narrow();
        await toTop();
        if (options.fullPage) {
          await page.setViewportSize({ width: size.width, height: Math.min(6000, Math.ceil(await tallest()) + 40) });
          await sleep(300);
        }
        await page.screenshot({ path: join(OUT, `${name}-${label}.png`) });
        if (label === "narrow" && options.afterNarrow) await options.afterNarrow();
      }
      await page.setViewportSize(WIDE);
      await sleep(200);
      log("screenshot", name);
    };
    // In a narrow window the Interview panel opens over the workspace from the room bar.
    const openDrawer = async () => {
      await page.getByRole("button", { name: /^Shared live|^Sharing paused/ }).first().click();
      await page.getByRole("complementary", { name: "Interview" }).waitFor();
    };
    const closeDrawer = async () => {
      await page.getByRole("complementary", { name: "Interview" }).getByRole("button", { name: "Close" }).click();
    };
    const room = () => fledgeApi("/api/room");

    // 1. Join from the home page. A bad code first, then an unreachable service, then the real one.
    await page.goto(uiUrl!);
    await page.getByRole("heading", { name: "Join a live interview" }).waitFor();
    const serviceField = page.getByLabel("Interview service");
    // The default arrives with the first room view over the socket, a moment after the page.
    await until(() => serviceField.inputValue(), (value) => value !== "", "the service field to fill", 10_000).catch(() => undefined);
    if ((await serviceField.inputValue()) !== origin) findings.push(`the service field was not filled from the default: ${await serviceField.inputValue()}`);
    await page.getByLabel("Join code").fill("FLG-000-000");
    await page.getByLabel("Your name").fill("Sam Rivera");
    await page.getByRole("button", { name: "Join", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "code" }).waitFor();
    await shoot("01-join-bad-code", { both: false });
    const closedPort = await freePort();
    await serviceField.fill(`http://127.0.0.1:${closedPort}`);
    await page.getByLabel("Join code").fill(code.toLowerCase().replaceAll("-", " "));
    await page.getByRole("button", { name: "Join", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "Could not reach" }).waitFor();
    await shoot("02-join-unreachable", { both: false });
    await serviceField.fill(origin);
    await shoot("03-join-form");
    await page.getByRole("button", { name: "Join", exact: true }).click();

    // 2. The waiting room.
    await page.getByRole("heading", { name: "Waiting for Acme Robotics Ltd to let you in" }).waitFor();
    await shoot("04-waiting");

    // 3. Admitted: the consent request. Then Lee joins while it is on screen.
    const danaSocket = new Staff("Dana");
    staff.push(danaSocket);
    const danaToken = await tokenFor(dana);
    await danaSocket.connect(danaToken.wsUrl, danaToken.token);
    const waiting = await danaSocket.waitFor((m) => m.type === "waiting" && m.body.entries.length === 1, "the candidate waiting");
    danaSocket.send("admit", { participantId: waiting.body.entries[0].participantId });
    await page.getByRole("heading", { name: /asks you to share this interview/ }).waitFor();
    await shoot("05-consent", { fullPage: true });
    const before = (await room()).consent.descriptorHash;
    const leeSocket = new Staff("Lee", "observer");
    staff.push(leeSocket);
    const leeToken = await tokenFor(lee);
    await leeSocket.connect(leeToken.wsUrl, leeToken.token);
    await until(room, (view) => view.consent?.descriptorHash !== before, "a new descriptor");
    await page.getByText("The request changed while you were reading it").waitFor();
    await shoot("06-consent-changed", { fullPage: true });

    // 4. Agree: the workspace with the room bar.
    await page.getByRole("button", { name: "Agree to the new request" }).click({ timeout: 10_000 });
    await page.getByText("Shared live with Acme Robotics Ltd").waitFor({ timeout: 30_000 });
    const live = await room();
    const sessionId = live.session.id as string;
    log("live", sessionId);

    // 5. Work in a shell tab.
    await page.getByRole("group", { name: "Open an agent or shell" }).getByRole("button", { name: "Shell" }).click();
    await page.locator(".fl-terminal").first().waitFor();
    await sleep(2500);
    await page.locator(".fl-terminal").first().click();
    await page.keyboard.type("echo refunds-checked > notes.txt\r", { delay: 20 });
    await until(
      async () => (await fledgeApi(`/api/sessions/${sessionId}/events?afterSeq=-1&limit=2000`)).events.map((e: any) => e.type),
      (types: string[]) => types.includes("command.run") || types.includes("file.edit"),
      "a recorded command",
      45_000,
    ).catch((error) => findings.push(`shell: ${(error as Error).message}`));

    // 6. The interviewer asks, offers a snippet, sets the timer and opens files; Priya joins.
    danaSocket.send("question.drop", {
      text: "Before you change the rounding, can you walk me through why refunds over 100 come out a penny short? I'd like to hear how you would confirm the cause first, and whether the same bug affects partial refunds or refunds in other currencies.",
    });
    danaSocket.send("snippet.drop", { text: "// a check you could add\nassert.equal(refund(100.05, 1), 100.05);\nassert.equal(refund(0.1 + 0.2, 1), 0.3);", language: "js" });
    danaSocket.send("timer.set", { endsAt: new Date(Date.now() + 44 * 60_000).toISOString() });
    await until(room, (view) => view.questions.length === 1 && view.snippets.length === 1 && view.timer !== null, "question, snippet and timer");
    danaSocket.send("files.list.get", {});
    await danaSocket.waitFor((m) => m.type === "files.list.result", "the file list");
    // A run of file views, which the report groups into one line.
    for (const path of ["fledge.task.json", "notes.txt", "missing.js", ".env", "fledge.task.json"]) {
      const before = danaSocket.messages.filter((m) => m.type === "files.read.result").length;
      danaSocket.send("files.read.get", { path });
      await until(() => danaSocket.messages.filter((m) => m.type === "files.read.result").length, (count) => count > before, `reading ${path}`);
    }
    const priyaSocket = new Staff("Priya");
    staff.push(priyaSocket);
    const priyaToken = await tokenFor(priya);
    await priyaSocket.connect(priyaToken.wsUrl, priyaToken.token);
    await until(room, (view) => view.rosterChanges.some((change: any) => change.participant.displayName === "Priya Shah-Lindqvist"), "Priya in the roster");
    await page.getByText("Priya Shah-Lindqvist").first().waitFor();
    await shoot("07-workspace-notice");
    // The room bar alone: whole names while they fit, then "and N more", the count always there.
    for (const [label, size] of [["wide", WIDE], ["narrow", NARROW], ["phone", { width: 560, height: 900 }]] as const) {
      await page.setViewportSize(size);
      await sleep(400);
      await page.screenshot({ path: join(OUT, `19-room-bar-${label}.png`), clip: { x: 0, y: 0, width: size.width, height: 100 } });
      const bar = await page.evaluate(() => {
        const list = document.querySelector("ul[aria-label='In the room']");
        const box = list?.parentElement;
        const width = list instanceof HTMLElement ? list.offsetWidth : 0;
        return { text: list?.textContent ?? "", overflow: box === null || box === undefined ? null : width > box.clientWidth + 1 };
      });
      log("room bar", label, bar);
      if (bar.overflow) findings.push(`room bar ${label}: names overflow (${bar.text})`);
    }
    await page.setViewportSize(WIDE);
    await page.getByRole("button", { name: "Show" }).click();
    await page.getByRole("heading", { name: "Questions" }).waitFor();
    await shoot("08-workspace-panel", { narrow: openDrawer, afterNarrow: closeDrawer });
    await shoot("09-workspace-panel-full", { fullPage: true, both: false });
    const copy = page.getByRole("button", { name: /Copy the snippet/ });
    await copy.click();
    await page.getByText("Copied").waitFor().catch(() => findings.push("copy did not say Copied"));

    // 7. Pause and resume.
    await page.locator(".no-print").getByRole("button", { name: "Pause sharing" }).first().click();
    await page.getByRole("dialog").waitFor();
    await shoot("10-pause-dialog", { both: false });
    await page.getByRole("dialog").getByRole("button", { name: "Pause sharing" }).click();
    await until(room, (view) => view.phase === "paused", "paused");
    await page.locator(".fl-terminal").first().click().catch(() => undefined);
    await page.getByRole("tab", { name: "Task" }).click();
    await page.locator(".fl-terminal").first().click();
    await page.keyboard.type("echo while-paused >> notes.txt\r", { delay: 20 });
    await sleep(2500);
    await page.getByRole("tab", { name: /Interview/ }).click();
    await shoot("11-paused", { narrow: openDrawer, afterNarrow: closeDrawer });
    await page.getByRole("button", { name: "Resume sharing" }).first().click();
    await until(room, (view) => view.phase === "live", "resumed");

    // 8. The connection drops; work goes on and is sent late.
    relay.cut(9_000);
    await until(room, (view) => view.connection.status === "reconnecting", "reconnecting", 15_000);
    await page.getByRole("tab", { name: "Task" }).click();
    await page.locator(".fl-terminal").first().click();
    await page.keyboard.type("echo offline-work >> notes.txt\r", { delay: 20 });
    await page.getByText("Reconnecting, your work is kept").waitFor();
    await page.getByRole("tab", { name: /Interview/ }).click();
    await shoot("12-reconnecting", { narrow: openDrawer, afterNarrow: closeDrawer });
    await until(room, (view) => view.connection.status === "open" && view.witness.receiptsThroughSeq === view.witness.lastSeq, "back and caught up", 60_000);

    // A look at the leave dialog, then stay.
    await page.getByRole("button", { name: "Leave interview" }).click();
    await page.getByRole("dialog").filter({ hasText: "Leave the interview?" }).waitFor();
    await shoot("13-leave-dialog", { both: false });
    await page.getByRole("dialog").getByRole("button", { name: "Stay" }).click();

    // 9. The interviewer ends it: ending, then ended with the certificate.
    danaSocket.send("room.end", {});
    await page.waitForURL(/\/interview$/, { timeout: 30_000 });
    await shoot("14-ending", { both: false });
    await until(room, (view) => view.phase === "ended", "the end", 60_000);
    await page.getByRole("heading", { name: "The interviewer ended the interview" }).waitFor();
    await shoot("15-ended");
    const ended = await room();
    const witness = await danaApi("GET", `/v1/staff/interviews/${interviewId}/witness`);
    writeFileSync(join(OUT, "witness.json"), JSON.stringify(witness.json, null, 2));
    if (ended.witness?.certificate?.status !== "complete") findings.push(`certificate: ${JSON.stringify(ended.witness?.certificate)}`);

    // 10. The report and its trust section.
    await page.getByRole("link", { name: "Open the report" }).click();
    await page.getByRole("heading", { name: "How this was recorded" }).waitFor({ timeout: 60_000 });
    await shoot("16-report-top");
    await shoot("16-report-full", { fullPage: true, both: false });
    const trust = page.locator("section[aria-labelledby='trust-heading']");
    await trust.scrollIntoViewIfNeeded();
    for (const [name, size] of [["wide", WIDE], ["narrow", NARROW]] as const) {
      await page.setViewportSize(size);
      await sleep(250);
      await trust.screenshot({ path: join(OUT, `17-report-trust-${name}.png`) });
    }
    // What the room did, in the transcript.
    const happened = page.locator("article section").filter({ has: page.getByRole("heading", { name: "What happened" }) });
    for (const [name, size] of [["wide", WIDE], ["narrow", NARROW]] as const) {
      // Tall enough that the whole section is on screen, since panes scroll inside the page.
      await page.setViewportSize({ width: size.width, height: 3200 });
      await sleep(300);
      await happened.scrollIntoViewIfNeeded();
      await happened.screenshot({ path: join(OUT, `20-report-transcript-${name}.png`) });
    }
    const transcriptText = await happened.innerText();
    for (const expected of ["agreed to share this session", "Dana Okafor asked:", "offered a snippet", "set the timer", "Sharing paused for", "joined the room", "Dana Okafor opened", "ended the interview"]) {
      if (!transcriptText.includes(expected)) findings.push(`transcript is missing "${expected}"`);
    }
    await page.setViewportSize(WIDE);
    await page.emulateMedia({ media: "print" });
    await page.pdf({ path: join(OUT, "18-report-print.pdf") }).catch(() => undefined);
    await page.screenshot({ path: join(OUT, "18-report-print-full.png"), fullPage: true });
    await page.emulateMedia({ media: "screen" });
    const report = await fledgeApi(`/api/sessions/${sessionId}/report`);
    log("trust", report.trust.level, report.trust.caveats);
    writeFileSync(join(OUT, "report-trust.json"), JSON.stringify(report.trust, null, 2));
    const events = (await fledgeApi(`/api/sessions/${sessionId}/events?afterSeq=-1&limit=2000`)).events.map((e: any) => e.type);
    writeFileSync(join(OUT, "event-types.json"), JSON.stringify(events));

    // 11. Done: back to idle.
    await page.goto(`${fledgeOrigin}/interview`);
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByRole("heading", { name: "Join a live interview" }).waitFor();
    log("idle again");

    // 12. The same session opened as a shared report file: the transcript shows the room there too.
    const bundle = await fledgeApi(`/api/sessions/${sessionId}/bundle`);
    await page.locator("input[type=file]").setInputFiles({ name: "interview.fledge.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(bundle)) });
    await page.getByText("Opened from a file").first().waitFor({ timeout: 30_000 });
    const shared = page.locator("article section").filter({ has: page.getByRole("heading", { name: "What happened" }) });
    await page.setViewportSize({ width: WIDE.width, height: 3200 });
    await sleep(300);
    await shared.scrollIntoViewIfNeeded();
    await shared.screenshot({ path: join(OUT, "21-shared-report-transcript-wide.png") });
    const sharedText = await shared.innerText();
    if (!sharedText.includes("Dana Okafor asked:")) findings.push("the shared report's transcript has no room entries");
    const sharedTrust = await page.locator("section[aria-labelledby='trust-heading']").innerText();
    log("shared trust", sharedTrust.split("\n").slice(0, 2));
    writeFileSync(join(OUT, "service.log"), serviceLog);
    writeFileSync(join(OUT, "fledge.log"), fledgeLog);
  } finally {
    writeFileSync(join(OUT, "findings.json"), JSON.stringify(findings, null, 2));
    log("findings", findings);
    for (const socket of staff) socket.close();
    await browser?.close().catch(() => undefined);
    if (fledge !== null && fledge.connected) {
      fledge.send("shutdown");
      await until(() => fledge!.exitCode, (code) => code !== null, "Fledge to stop", 10_000).catch(() => undefined);
    }
    relay.close();
    for (const child of children) stopTree(child);
    await sleep(500);
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

await main();
