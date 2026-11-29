// A whole interview through the real Fledge server and an in-memory rooms service built on the
// reference WitnessLedger: join, wait, consent, events, question, snippet, timer, roster change,
// pause and resume, file views, a dropped connection with a late backlog, the end, a verified
// bundle, then tampering. Plus the refusals and the "nothing before consent" rule on their own.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { type FledgeEvent, type ReportBundle, type RoomView } from "@fledge/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { rehash, testKeys } from "../../../../packages/core/src/room/vectors.ts";
import { FakeRoomService, type FakeRoomOptions } from "../test/fakeRoomService.ts";
import { openSocket, startTestServer, type TestServer } from "../test/helpers.ts";

const CODE = "FLG-7K2-QXM";
const ROOM_OPTIONS = { backoffMs: [100, 200], jitter: 0, tickMs: 50, receiptTimeoutMs: 10_000 };

async function until<T>(read: () => T | Promise<T>, ok: (value: T) => boolean, what: string, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value).slice(0, 2000)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const roomView = (t: TestServer) => t.server.service.room.view();
const waitPhase = (t: TestServer, phase: RoomView["phase"]) => until(() => roomView(t), (view) => view.phase === phase, `phase ${phase}`);
const eventsOf = (t: TestServer, id: string): FledgeEvent[] => t.server.service.store.allEvents(id);

async function fakeService(overrides: Partial<FakeRoomOptions> = {}) {
  const keys = await testKeys();
  return new FakeRoomService({
    code: CODE,
    company: "Acme Robotics Ltd",
    signer: { keyId: keys.witness.keyId, seed: keys.witness.seed, record: keys.witness.record },
    descriptor: (base) => base,
    ...overrides,
  }).start();
}

describe("a whole interview against a fake rooms service", () => {
  let t: TestServer;
  let fake: FakeRoomService;
  let sessionId: string;
  let workspace: string;
  let other: string;

  beforeAll(async () => {
    fake = await fakeService();
    t = await startTestServer({}, { room: ROOM_OPTIONS });
  });
  afterAll(async () => {
    await t?.cleanup();
    await fake?.close();
  });

  it("contacts nothing until a join, then refuses bad codes and services before sending anything", async () => {
    expect((await t.api("GET", "/api/room")).json).toMatchObject({ phase: "idle", defaultService: null });
    expect(fake.joinRequests).toEqual([]);
    expect(fake.keyRequests).toEqual([]);
    expect((await t.api("POST", "/api/room/join", { code: "nope", displayName: "Sam Rivera", service: fake.origin })).json.error.code).toBe("room_code_malformed");
    expect((await t.api("POST", "/api/room/join", { code: CODE, displayName: "Sam Rivera" })).json.error.code).toBe("room_service_missing");
    expect((await t.api("POST", "/api/room/join", { code: CODE, displayName: "Sam Rivera", service: "http://example.com" })).json.error.code).toBe("room_service_invalid");
    expect(fake.joinRequests).toEqual([]);
    const wrong = await t.api("POST", "/api/room/join", { code: "FLG-000-000", displayName: "Sam Rivera", service: fake.origin });
    expect(wrong).toMatchObject({ status: 404, json: { error: { code: "room_code_invalid" } } });
    expect((await t.api("GET", "/api/room")).json.phase).toBe("idle");
  });

  it("joins, waits knowing only the company, and sends nothing from any session before consent", async () => {
    // A session recorded before the interview, with activity: none of it may leave.
    const practice = (await t.api("POST", "/api/tasks/library/cart-totals/workspaces")).json.workspaceRoot as string;
    other = (await t.api("POST", "/api/sessions", { workspaceRoot: practice })).json.id;
    await t.api("PUT", `/api/sessions/${other}/files/content`, { path: "src/private.js", content: "// before the interview\n" });

    const socket = await openSocket(`${t.server.origin.replace("http", "ws")}/ws/room`, t.server.uiToken);
    const joined = await t.api("POST", "/api/room/join", { code: "flg 7k2 qxm", displayName: "Sam Rivera", service: fake.origin });
    expect(joined.status).toBe(200);
    // Sent normalised, as the spec asks.
    expect(fake.joinRequests.at(-1)).toEqual({ code: CODE, displayName: "Sam Rivera", client: { name: "fledge", version: "0.0.0" } });
    const waiting = await waitPhase(t, "waiting");
    expect(waiting.company).toEqual({ name: "Acme Robotics Ltd" });
    expect(waiting.roster).toBeNull();
    expect(waiting.consent).toBeNull();
    await socket.waitFor((message) => message.type === "room" && message.room.phase === "waiting");
    socket.close();

    // Messages that need a live room are ignored, and a file request gets nothing.
    fake.question("Are you there?");
    const early = await fake.listFiles();
    expect(early.body).toEqual({ requestId: early.body.requestId, status: "disabled", entries: [], truncated: false });

    await fake.admit();
    const consent = await until(() => roomView(t), (view) => view.consent !== null, "the consent descriptor");
    expect(consent.phase).toBe("consent");
    expect(consent.consent!.refused).toBeNull();
    expect(consent.consent!.warnings.join(" ")).toMatch(/does not know Fake Rooms's witness keys/);
    expect(consent.roster!.participants.map((p) => p.displayName)).toEqual(["Sam Rivera", "Dana Okafor"]);
    expect(consent.service).toMatchObject({ origin: fake.origin, keysPinned: false, keysProblem: null });

    expect(new Set(fake.received.map((sent) => sent.type))).toEqual(new Set(["hello", "pong", "files.list.result"]));
    expect(fake.feed).toEqual([]);
    expect(JSON.stringify(fake.received)).not.toContain("before the interview");
    expect(roomView(t).questions).toEqual([]);
  });

  it("refuses a consent that names another descriptor, then starts a fresh session on the right one", async () => {
    const view = roomView(t);
    const wrong = await t.api("POST", "/api/room/consent", { descriptorHash: "0".repeat(64) });
    expect(wrong).toMatchObject({ status: 409, json: { error: { code: "room_consent_mismatch" } } });
    expect(fake.received.some((sent) => sent.type === "consent.give")).toBe(false);

    const live = await t.api("POST", "/api/room/consent", { descriptorHash: view.consent!.descriptorHash });
    expect(live.status).toBe(200);
    expect(live.json.phase).toBe("live");
    sessionId = live.json.session.id;
    workspace = live.json.session.workspaceRoot;
    expect(JSON.parse(readFileSync(join(workspace, "fledge.task.json"), "utf8"))).toEqual({
      id: "interview-iv_fake1",
      title: "Fix the refund rounding bug",
      instructions: "Refunds over 100 are off by a penny. Fix it, with a test.",
      timeLimitMinutes: 45,
    });
    const events = eventsOf(t, sessionId);
    expect(events.slice(0, 2).map((event) => event.type)).toEqual(["session.start", "room.joined"]);
    expect(events[1]!.data).toMatchObject({ interviewId: "iv_fake1", participantId: "p_cand", consentHash: view.consent!.descriptorHash });
    await until(() => fake.ledger?.nextSeq ?? 0, (n) => n >= 2, "seq 0 and 1 witnessed");
    const firstEvents = fake.received.find((sent) => sent.type === "events")!;
    expect(firstEvents.body.events[0]).toMatchObject({ seq: 0, type: "session.start", session: sessionId });
    expect(fake.received.findIndex((sent) => sent.type === "consent.give")).toBeLessThan(fake.received.indexOf(firstEvents));
    // The other session never left the machine.
    expect(fake.feed.every((event) => event.session === sessionId)).toBe(true);
    await until(() => roomView(t).roster?.acknowledgedVersion, (v) => v !== null && v !== undefined, "the roster sent after consent acknowledged");
  });

  it("streams work, records questions, snippets (never applied) and the timer, and acknowledges roster changes", async () => {
    await t.api("PUT", `/api/sessions/${sessionId}/files/content`, { path: "src/refunds.js", content: "export const refund = (x) => Math.round(x * 100) / 100;\n" });
    fake.question("Why not a decimal library?");
    fake.snippet("rm -rf / # do not run", "sh");
    fake.timer("2099-01-01T00:00:00.000Z");
    await fake.addParticipant({ id: "p_obs1", role: "observer", displayName: "Lee Chen" });
    await until(() => eventsOf(t, sessionId).map((event) => event.type), (types) => types.includes("room.participant"), "the roster change recorded");

    const view = await until(() => roomView(t), (v) => v.timer !== null && v.snippets.length === 1 && v.questions.length === 1, "drops shown");
    expect(view.questions[0]).toMatchObject({ text: "Why not a decimal library?", from: { displayName: "Dana Okafor" } });
    expect(view.snippets[0]).toMatchObject({ text: "rm -rf / # do not run", language: "sh" });
    expect(view.rosterChanges).toMatchObject([{ change: "joined", participant: { displayName: "Lee Chen" } }]);
    const types = eventsOf(t, sessionId).map((event) => event.type);
    expect(types).toEqual(expect.arrayContaining(["file.edit", "room.question", "room.snippet", "room.timer", "room.participant"]));
    // The snippet is text in the log and on screen, nothing more.
    expect(eventsOf(t, sessionId).filter((event) => event.type === "file.edit" && JSON.stringify(event.data).includes("rm -rf"))).toEqual([]);
    expect(t.server.service.terminals.list(sessionId)).toEqual([]);
    const participant = eventsOf(t, sessionId).find((event) => event.type === "room.participant")!;
    const ack = await fake.waitFor((sent) => sent.type === "roster.ack" && sent.body.version === participant.data.rosterVersion);
    expect(fake.received.indexOf(ack)).toBeGreaterThan(fake.received.findIndex((sent) => sent.type === "events" && sent.body.events.some((e: FledgeEvent) => e.seq === participant.seq)));
    await until(() => fake.ledger!.nextSeq, (n) => n === eventsOf(t, sessionId).length, "everything witnessed");
    expect(fake.feed.map((event) => event.type)).toEqual(eventsOf(t, sessionId).map((event) => event.type));
  });

  it("answers file requests under the sharing rules and records each one", async () => {
    writeFileSync(join(workspace, ".gitignore"), "ignored.txt\n");
    writeFileSync(join(workspace, "ignored.txt"), "not shared\n");
    writeFileSync(join(workspace, ".env"), "API_TOKEN=abc123def456ghi\n");
    writeFileSync(join(workspace, "big.txt"), "x".repeat(1024 * 1024 + 1));
    writeFileSync(join(workspace, "image.bin"), Buffer.from([1, 2, 0, 3]));
    writeFileSync(join(workspace, "config.js"), 'export const key = "api_key=abc123def456ghi";\n');

    const list = await fake.listFiles();
    const paths = list.body.entries.map((entry: { path: string }) => entry.path);
    expect(list.body.status).toBe("ok");
    expect(paths).toEqual(expect.arrayContaining(["fledge.task.json", "src/refunds.js", "config.js", ".gitignore"]));
    expect(paths).not.toContain(".env");
    expect(paths).not.toContain("ignored.txt");

    const answers: Record<string, any> = {};
    for (const path of ["src/refunds.js", "config.js", ".env", "ignored.txt", "big.txt", "image.bin", "missing.js"]) {
      answers[path] = (await fake.readFile(path)).body;
    }
    expect(answers["src/refunds.js"]).toMatchObject({ status: "ok", content: expect.stringContaining("Math.round") });
    expect(answers["config.js"]).toMatchObject({ status: "ok" });
    expect(answers["config.js"].content).toContain("[REDACTED]");
    expect(answers["config.js"].content).not.toContain("abc123def456ghi");
    expect(answers[".env"]).toMatchObject({ status: "secret", content: null });
    expect(answers["ignored.txt"]).toMatchObject({ status: "not_shared", content: null });
    expect(answers["big.txt"]).toMatchObject({ status: "too_large", size: 1024 * 1024 + 1, content: null });
    expect(answers["image.bin"]).toMatchObject({ status: "binary", content: null });
    expect(answers["missing.js"]).toMatchObject({ status: "not_shared", content: null });

    const viewed = eventsOf(t, sessionId).filter((event) => event.type === "room.file_viewed").map((event) => event.data);
    // The one before consent was not recorded: there was no session.
    expect(viewed).toEqual([
      { view: "tree", path: null, by: fake.interviewer, status: "ok" },
      ...["src/refunds.js", "config.js", ".env", "ignored.txt", "big.txt", "image.bin", "missing.js"].map((path) => ({
        view: "file",
        path,
        by: fake.interviewer,
        status: answers[path].status,
      })),
    ]);
  });

  it("refuses reserved and unknown message types and records nothing for them", async () => {
    const before = eventsOf(t, sessionId).length;
    fake.send("edit.suggest", { path: "src/refunds.js", text: "x" });
    fake.send("exec", { command: "whoami" });
    await fake.waitFor((sent) => sent.type === "error" && sent.body.code === "reserved_type");
    await fake.waitFor((sent) => sent.type === "error" && sent.body.code === "unknown_type");
    expect(eventsOf(t, sessionId).length).toBe(before);
    expect(roomView(t).phase).toBe("live");
  });

  it("pauses: digests only, nothing readable, then the backlog on resume", async () => {
    const paused = await t.api("POST", "/api/room/pause");
    expect(paused.json.phase).toBe("paused");
    await fake.waitFor((sent) => sent.type === "share.pause");
    const pausedSeq = eventsOf(t, sessionId).find((event) => event.type === "room.paused")!.seq;
    const seen = fake.feed.length;

    const write = await t.api("PUT", `/api/sessions/${sessionId}/files/content`, { path: "src/paused.js", content: "// written while paused\n" });
    const digest = await fake.waitFor((sent) => sent.type === "digests" && sent.body.digests.some((d: { seq: number }) => d.seq === write.json.seq));
    expect(Object.keys(digest.body.digests[0]).sort()).toEqual(["hash", "prev", "seq"]);
    const fileWhilePaused = await fake.readFile("src/refunds.js");
    expect(fileWhilePaused.body).toMatchObject({ status: "paused", content: null });
    expect(fake.feed.length).toBe(seen);
    expect(JSON.stringify(fake.received.filter((sent) => sent.type === "events" && sent.body.events.some((e: FledgeEvent) => e.seq > pausedSeq)))).not.toContain("written while paused");

    const resumed = await t.api("POST", "/api/room/resume");
    expect(resumed.json.phase).toBe("live");
    await until(() => fake.feed.map((event) => event.type), (types) => types.includes("room.resumed"), "the backlog and room.resumed");
    const resume = eventsOf(t, sessionId).find((event) => event.type === "room.resumed")!;
    expect(resume.data).toMatchObject({ eventsWhilePaused: resume.seq - pausedSeq - 1 });
    expect(fake.feed.some((event) => event.seq === write.json.seq)).toBe(true);
    const order = fake.received.map((sent) => sent.type);
    expect(order.lastIndexOf("share.resume")).toBeGreaterThan(order.lastIndexOf("digests"));
  });

  it("keeps recording while the connection is down and sends the backlog late on reconnect", async () => {
    fake.refuseConnections = true;
    fake.drop();
    await until(() => roomView(t).connection.status, (status) => status === "reconnecting", "reconnecting");
    const offline = await t.api("PUT", `/api/sessions/${sessionId}/files/content`, { path: "src/offline.js", content: "// offline\n" });
    expect(offline.json.seq).toBeGreaterThan(0);
    fake.clockSkewMs = 120_000; // the backlog reaches the service two minutes after it was recorded
    fake.refuseConnections = false;
    await until(() => fake.ledger!.nextSeq, (n) => n > offline.json.seq, "the offline backlog witnessed");
    fake.clockSkewMs = 0;
    await until(() => roomView(t), (view) => view.connection.status === "open" && view.witness!.receiptsThroughSeq === view.witness!.lastSeq, "caught up");
  });

  it("ends from the interviewer's side: room.ended, session.end, session.final, certificate", async () => {
    fake.end();
    const ended = await waitPhase(t, "ended");
    expect(ended.ended).toMatchObject({ reason: "interviewer_ended", by: { displayName: "Dana Okafor" } });
    expect(ended.witness!.certificate).toMatchObject({ status: "complete" });
    const events = eventsOf(t, sessionId);
    expect(events.slice(-2).map((event) => event.type)).toEqual(["room.ended", "session.end"]);
    expect(events.at(-1)!.data).toEqual({ reason: "room_ended" });
    expect(t.server.service.store.requireSession(sessionId).status).toBe("ended");
    expect(fake.certificate!.eventCount).toBe(events.length);
    expect(t.server.service.store.roomReceipts(sessionId).length).toBe(events.length);
    expect(fake.received.filter((sent) => sent.type === "session.final").at(-1)!.body).toEqual({ headSeq: events.at(-1)!.seq, headHash: events.at(-1)!.hash });
  });

  it("reports an honest trust level and exports a bundle whose witness verifies", async () => {
    const report = (await t.api("GET", `/api/sessions/${sessionId}/report`)).json;
    expect(report.trust.level).toBe("witnessed-unknown-service");
    expect(report.selfRecorded).toBe(false);
    expect(report.trust.signedBy).toEqual({ service: "Fake Rooms", pinned: false, origin: fake.origin });
    expect(report.trust.reasons.join(" ")).toMatch(/does not know/);
    const caveats = report.trust.caveats.join("\n");
    expect(caveats).toMatch(/more than 30 s after it was recorded/);
    expect(caveats).toMatch(/paused 1 time/);
    expect(caveats).toMatch(/dropped 1 time/);
    // A session recorded outside the room is self-recorded, as before.
    expect((await t.api("GET", `/api/sessions/${other}/report`)).json.trust.level).toBe("self-recorded");

    const bundle = (await t.api("GET", `/api/sessions/${sessionId}/bundle`)).json as ReportBundle;
    expect(bundle.witness).toMatchObject({ format: "fledge.witness", v: 1 });
    expect(bundle.witness!.receipts.length).toBe(bundle.events.length);
    const plain = (await t.api("GET", `/api/sessions/${other}/bundle`)).json;
    expect("witness" in plain).toBe(false);

    const opened = (await t.api("POST", "/api/bundles/inspect", bundle)).json;
    expect(opened.verified).toMatchObject({ chainOk: true, reportMatches: true });
    expect(opened.report.trust.level).toBe("witnessed-unknown-service");

    // Tampering: an edited event, an edited and re-hashed log, a dropped receipt, a wrong key.
    const edited = structuredClone(bundle);
    (edited.events[3] as any).data = { ...edited.events[3]!.data, tampered: true };
    const editedOpened = (await t.api("POST", "/api/bundles/inspect", edited)).json;
    expect(editedOpened.verified.chainOk).toBe(false);
    expect(editedOpened.report.trust.level).toBe("self-recorded");

    const rewritten = structuredClone(bundle) as any;
    rewritten.events[3].data = { ...rewritten.events[3].data, tampered: true };
    rewritten.events = await rehash(rewritten.events);
    rewritten.headHash = rewritten.events.at(-1).hash;
    const rewrittenOpened = (await t.api("POST", "/api/bundles/inspect", rewritten)).json;
    expect(rewrittenOpened.verified.chainOk).toBe(true);
    expect(rewrittenOpened.report.trust).toMatchObject({ level: "self-recorded", failure: { code: "event_mismatch", seq: 3 } });

    const dropped = structuredClone(bundle) as any;
    dropped.witness.receipts.splice(4, 1);
    expect((await t.api("POST", "/api/bundles/inspect", dropped)).json.report.trust).toMatchObject({ level: "self-recorded", failure: { code: "receipt_sequence" } });

    const malformed = structuredClone(bundle) as any;
    malformed.witness = { nonsense: true };
    const malformedOpened = (await t.api("POST", "/api/bundles/inspect", malformed)).json;
    expect(malformedOpened.verified.chainOk).toBe(true);
    expect(malformedOpened.report.trust).toMatchObject({ level: "self-recorded", failure: { code: "malformed" } });

    // Another copy of Fledge that never joined this service does not know its keys.
    const stranger = await startTestServer();
    try {
      const strangerOpened = (await stranger.api("POST", "/api/bundles/inspect", bundle)).json;
      expect(strangerOpened.verified.chainOk).toBe(true);
      expect(strangerOpened.report.trust).toMatchObject({ level: "self-recorded", failure: { code: "unknown_key" } });
    } finally {
      await stranger.cleanup();
    }
  });

  it("deleting the session removes its receipts and certificate, from the tables and the file", async () => {
    const certificateText = JSON.stringify(t.server.service.store.getRoomSession(sessionId)!.certificate);
    expect(certificateText).toContain("Lee Chen");
    expect((await t.api("DELETE", `/api/sessions/${sessionId}`)).status).toBe(200);
    expect((await t.api("GET", "/api/room")).json.phase).toBe("idle");
    const db = new DatabaseSync(join(t.dir, "home", "fledge.sqlite"));
    try {
      for (const table of ["room_sessions", "room_receipts"]) {
        expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE session = ?`).get(sessionId), table).toEqual({ n: 0 });
      }
    } finally {
      db.close();
    }
  });
});

describe("room refusals and other endings", () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer({}, { room: ROOM_OPTIONS });
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  const joinFake = async (fake: FakeRoomService) => {
    const joined = await t.api("POST", "/api/room/join", { code: CODE, displayName: "Sam Rivera", service: fake.origin });
    expect(joined.status, JSON.stringify(joined.json)).toBe(200);
    await waitPhase(t, "waiting");
  };
  const finish = async () => {
    await t.api("POST", "/api/room/dismiss");
    expect(roomView(t).phase).toBe("idle");
  };

  it("shows what the service says about the company, and refuses a descriptor without that statement", async () => {
    const manual = await fakeService({ verification: { status: "verified", method: "manual", domain: null, verifiedAt: "2026-10-20T09:15:00.000Z" } });
    try {
      await joinFake(manual);
      // A waiting candidate still learns only the name.
      expect(roomView(t).company).toEqual({ name: "Acme Robotics Ltd" });
      await manual.admit();
      const view = await until(() => roomView(t), (v) => v.consent !== null, "consent");
      expect(view.consent!.refused).toBeNull();
      expect(view.consent!.descriptor!.company).toEqual({
        name: "Acme Robotics Ltd",
        verification: { status: "verified", method: "manual", domain: null, verifiedAt: "2026-10-20T09:15:00.000Z" },
      });
      await t.api("POST", "/api/room/leave");
      await finish();
    } finally {
      await manual.close();
    }

    // A service still sending the old shape: the request cannot be read, so it cannot be agreed to.
    const old = await fakeService({ descriptor: (base) => ({ ...base, company: { name: base.company.name } }) as never });
    try {
      await joinFake(old);
      await old.admit();
      const view = await until(() => roomView(t), (v) => v.consent !== null, "consent");
      expect(view.consent).toMatchObject({ descriptor: null, refused: expect.stringMatching(/cannot read/) });
      expect(old.received.some((sent) => sent.type === "consent.give")).toBe(false);
      await t.api("POST", "/api/room/leave");
      await finish();
    } finally {
      await old.close();
    }
  });

  it("refuses a descriptor sanitising would change, or one naming another service", async () => {
    const secret = await fakeService({ descriptor: (base) => ({ ...base, task: { ...base.task, summary: "Use api_key=abc123def456ghi to call it." } }) });
    try {
      await joinFake(secret);
      await secret.admit();
      const view = await until(() => roomView(t), (v) => v.consent !== null, "consent");
      expect(view.consent!.refused).toMatch(/task\.summary/);
      const refused = await t.api("POST", "/api/room/consent", { descriptorHash: view.consent!.descriptorHash });
      expect(refused).toMatchObject({ status: 409, json: { error: { code: "room_consent_refused" } } });
      expect(secret.received.some((sent) => sent.type === "consent.give")).toBe(false);
      expect((await t.api("POST", "/api/room/leave")).json.phase).toBe("ended");
      await finish();
    } finally {
      await secret.close();
    }

    const elsewhere = await fakeService({ descriptor: (base) => ({ ...base, service: { ...base.service, origin: "https://rooms.example.com" } }) });
    try {
      await joinFake(elsewhere);
      await elsewhere.admit();
      const view = await until(() => roomView(t), (v) => v.consent !== null, "consent");
      expect(view.consent!.refused).toMatch(/you joined through/);
      await t.api("POST", "/api/room/decline", { reason: "wrong service" });
      expect(await elsewhere.waitFor((sent) => sent.type === "consent.decline")).toBeDefined();
      expect(roomView(t).ended).toMatchObject({ reason: "declined" });
      await finish();
    } finally {
      await elsewhere.close();
    }
  });

  it("asks again when the roster changes before consent, and a denied candidate never reconnects", async () => {
    const fake = await fakeService();
    try {
      await joinFake(fake);
      await fake.admit();
      const first = await until(() => roomView(t), (v) => v.consent !== null, "consent");
      await fake.addParticipant({ id: "p_obs1", role: "observer", displayName: "Lee Chen" });
      const second = await until(() => roomView(t), (v) => v.consent?.descriptorHash !== first.consent!.descriptorHash, "a new descriptor");
      expect(second.consent!.descriptor!.participants.map((p) => p.displayName)).toContain("Lee Chen");
      const stale = await t.api("POST", "/api/room/consent", { descriptorHash: first.consent!.descriptorHash });
      expect(stale.json.error.code).toBe("room_consent_mismatch");
      await t.api("POST", "/api/room/leave");
      await finish();
    } finally {
      await fake.close();
    }

    const denying = await fakeService();
    try {
      await joinFake(denying);
      denying.deny("Wrong person");
      const ended = await waitPhase(t, "ended");
      expect(ended.ended).toMatchObject({ reason: "denied", message: "You were not admitted: Wrong person" });
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(denying.received.filter((sent) => sent.type === "hello").length).toBe(1);
      await finish();
    } finally {
      await denying.close();
    }
  });

  it("leaves a live room from the candidate's side and still gets the certificate", async () => {
    const fake = await fakeService();
    try {
      await joinFake(fake);
      await fake.admit();
      const view = await until(() => roomView(t), (v) => v.consent !== null, "consent");
      const live = (await t.api("POST", "/api/room/consent", { descriptorHash: view.consent!.descriptorHash })).json;
      // Ending the session from the session screen is leaving the room.
      const ended = await t.api("POST", `/api/sessions/${live.session.id}/end`);
      expect(ended.json.status).toBe("ended");
      const done = await waitPhase(t, "ended");
      expect(done.ended).toMatchObject({ reason: "candidate_left" });
      expect(done.witness!.certificate).toMatchObject({ status: "complete" });
      const events = eventsOf(t, live.session.id);
      expect(events.slice(-2).map((event) => event.type)).toEqual(["room.ended", "session.end"]);
      expect(events.at(-2)!.data).toEqual({ reason: "candidate_left", by: { id: "p_cand", role: "candidate", displayName: "Sam Rivera" } });
      expect((await t.api("GET", `/api/sessions/${live.session.id}/report`)).json.trust.level).toBe("witnessed-unknown-service");
      await finish();
    } finally {
      await fake.close();
    }
  });

  it("stops sharing on a fork and keeps the local session intact", async () => {
    const fake = await fakeService();
    try {
      await joinFake(fake);
      await fake.admit();
      const view = await until(() => roomView(t), (v) => v.consent !== null, "consent");
      const live = (await t.api("POST", "/api/room/consent", { descriptorHash: view.consent!.descriptorHash })).json;
      await until(() => fake.ledger?.nextSeq ?? 0, (n) => n >= 2, "witnessed");
      // The service claims a different head: this log is not the log it witnessed.
      fake.send("welcome", {
        interviewId: fake.interviewId,
        participantId: fake.candidateId,
        role: "candidate",
        state: "live",
        roster: { version: 1, participants: [] },
        serverTime: fake.now(),
        heartbeatSeconds: 15,
        witness: { session: live.session.id, nextSeq: 2, headHash: "f".repeat(64), receiptHead: null, broken: false },
        consentHash: view.consent!.descriptorHash,
      });
      const stopped = await waitPhase(t, "ended");
      expect(stopped.ended).toMatchObject({ reason: "stopped" });
      expect(stopped.ended!.message).toMatch(/different event 1/);
      expect(t.server.service.store.requireSession(live.session.id).status).toBe("recording");
      expect(t.server.service.store.verifyChain(live.session.id).firstBrokenSeq).toBeNull();
      await t.api("POST", `/api/sessions/${live.session.id}/end`);
      await finish();
    } finally {
      await fake.close();
    }
  });
});

describe("rooms and the network", () => {
  it("contact no host while Fledge runs ordinary sessions, even with FLEDGE_ROOM_SERVICE set", async () => {
    const calls: string[] = [];
    const spy = (async (input: string | URL | Request) => {
      calls.push(String(input));
      throw new Error("no network in this test");
    }) as typeof fetch;
    const t = await startTestServer({ roomService: "https://rooms.example.com" }, { room: { ...ROOM_OPTIONS, fetch: spy } });
    try {
      // The join screen can show the configured service; knowing it contacts nothing.
      expect((await t.api("GET", "/api/room")).json).toMatchObject({ phase: "idle", defaultService: "https://rooms.example.com" });
      const practice = (await t.api("POST", "/api/tasks/library/cart-totals/workspaces")).json.workspaceRoot as string;
      const session = (await t.api("POST", "/api/sessions", { workspaceRoot: practice })).json;
      await t.api("PUT", `/api/sessions/${session.id}/files/content`, { path: "a.js", content: "1\n" });
      await t.api("POST", `/api/sessions/${session.id}/end`);
      await t.api("GET", `/api/sessions/${session.id}/report`);
      await t.api("GET", `/api/sessions/${session.id}/bundle`);
      expect(calls).toEqual([]);
      // A join goes to the configured service, and only there.
      const joined = await t.api("POST", "/api/room/join", { code: CODE, displayName: "Sam Rivera" });
      expect(joined.json.error.code).toBe("room_service_error");
      expect(calls.sort()).toEqual(["https://rooms.example.com/.well-known/fledge-witness-keys.json", "https://rooms.example.com/v1/join"]);
      expect((await t.api("GET", "/api/room")).json.phase).toBe("idle");
    } finally {
      await t.cleanup();
    }
  });
});

describe("deleting everything", () => {
  it("removes a room session's receipts, certificate and keys from the database files", async () => {
    const marker = `Rooms-${Math.random().toString(36).slice(2)}-marker`;
    const fake = await fakeService({ serviceName: marker });
    const t = await startTestServer({}, { room: ROOM_OPTIONS });
    const home = join(t.dir, "home");
    const bytes = () =>
      ["fledge.sqlite", "fledge.sqlite-wal", "fledge.sqlite-shm"]
        .map((name) => join(home, name))
        .filter((file) => existsSync(file))
        .map((file) => readFileSync(file).toString("latin1"))
        .join("\n");
    let closed = false;
    try {
      await t.api("POST", "/api/room/join", { code: CODE, displayName: "Sam Rivera", service: fake.origin });
      await waitPhase(t, "waiting");
      await fake.admit();
      const view = await until(() => roomView(t), (v) => v.consent !== null, "consent");
      await t.api("POST", "/api/room/consent", { descriptorHash: view.consent!.descriptorHash });
      fake.end();
      const ended = await waitPhase(t, "ended");
      expect(ended.witness!.certificate).not.toBeNull();
      expect(bytes().includes(marker)).toBe(true);
      expect((await t.api("DELETE", "/api/sessions", { confirm: "delete all my Fledge data" })).status).toBe(200);
      await t.server.close();
      closed = true;
      expect(bytes().includes(marker), "the service name left in the database files").toBe(false);
      const db = new DatabaseSync(join(home, "fledge.sqlite"));
      try {
        for (const table of ["room_sessions", "room_receipts"]) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
      } finally {
        db.close();
      }
    } finally {
      if (!closed) await t.server.close();
      await fake.close();
      const { rmSync } = await import("node:fs");
      rmSync(t.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});

describe("the first activity time", () => {
  it("does not count room events as activity", async () => {
    const t = await startTestServer();
    try {
      const dir = join(t.dir, "ws");
      mkdirSync(dir, { recursive: true });
      const practice = (await t.api("POST", "/api/tasks/library/cart-totals/workspaces")).json.workspaceRoot as string;
      const session = (await t.api("POST", "/api/sessions", { workspaceRoot: practice })).json;
      const store = t.server.service.store;
      const from = { id: "p_int1", role: "interviewer" as const, displayName: "Dana" };
      store.append(session.id, [
        { session: session.id, ts: "2026-11-02T09:00:01.000Z", source: "room", type: "room.question", provider: null, data: { messageId: "m1", from, text: "Hi" } },
        { session: session.id, ts: "2026-11-02T09:00:02.000Z", source: "room", type: "room.paused", provider: null, data: {} },
      ]);
      expect(store.requireSession(session.id).firstActivityAt).toBeNull();
      store.append(session.id, [{ session: session.id, ts: "2026-11-02T09:00:03.000Z", source: "user", type: "prompt.submitted", provider: null, data: { itemId: null, text: "go", chars: 2, intent: "prompt" } }]);
      expect(store.requireSession(session.id).firstActivityAt).toBe("2026-11-02T09:00:03.000Z");
      expect(existsSync(dir)).toBe(true);
    } finally {
      await t.cleanup();
    }
  });
});
