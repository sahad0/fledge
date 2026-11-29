// Connections that drop at the worst moment. Whatever the engine owes the service (paused content,
// `leave`, `session.final`, a decline) must stay owed until the service has confirmed it, and be
// sent again after a reconnect. Each case cuts the connection exactly as a chosen frame is on its
// way, so that frame and everything after it is lost.
import { rmSync } from "node:fs";

import type { RoomView } from "@fledge/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { testKeys } from "../../../../packages/core/src/room/vectors.ts";
import { FakeRoomService } from "../test/fakeRoomService.ts";
import { startTestServer, type TestServer } from "../test/helpers.ts";

const CODE = "FLG-7K2-QXM";
const ROOM_OPTIONS = { backoffMs: [100, 200], jitter: 0, tickMs: 50, receiptTimeoutMs: 10_000 };

async function until<T>(read: () => T | Promise<T>, ok: (value: T) => boolean, what: string, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value).slice(0, 1500)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("content and messages owed to the service survive a dropped connection", () => {
  let t: TestServer;
  let fake: FakeRoomService;
  const view = () => t.server.service.room.view();
  const phase = (p: RoomView["phase"]) => until(view, (v) => v.phase === p, `phase ${p}`);
  const edit = (sessionId: string, path: string) =>
    t.api("PUT", `/api/sessions/${sessionId}/files/content`, { path, content: `// ${path}\n` }).then((r) => r.json.seq as number);
  const reconnected = () => until(view, (v) => v.connection.status === "open" && v.connection.attempt === 0, "reconnected");

  beforeEach(async () => {
    const keys = await testKeys();
    fake = await new FakeRoomService({
      code: CODE,
      company: "Acme Robotics Ltd",
      signer: { keyId: keys.witness.keyId, seed: keys.witness.seed, record: keys.witness.record },
      descriptor: (base) => base,
    }).start();
    t = await startTestServer({}, { room: ROOM_OPTIONS });
  });
  afterEach(async () => {
    await t.server.close();
    await fake.close();
    rmSync(t.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  async function live(): Promise<string> {
    await t.api("POST", "/api/room/join", { code: CODE, displayName: "Sam Rivera", service: fake.origin });
    await phase("waiting");
    await fake.admit();
    const asked = await until(view, (v) => v.consent !== null, "consent");
    const consented = await t.api("POST", "/api/room/consent", { descriptorHash: asked.consent!.descriptorHash });
    await until(() => fake.ledger?.nextSeq ?? 0, (n) => n >= 2, "seq 0 and 1 witnessed");
    return consented.json.session.id as string;
  }

  async function pausedWithBacklog(sessionId: string): Promise<number[]> {
    await t.api("POST", "/api/room/pause");
    await fake.waitFor((sent) => sent.type === "share.pause");
    const seqs = [await edit(sessionId, "a.js"), await edit(sessionId, "b.js")];
    await until(() => fake.ledger!.nextSeq, (n) => n > seqs[1]!, "the paused events witnessed as digests");
    return seqs;
  }

  /** Ends from the interviewer's side and returns the report once the certificate is in. */
  async function endAndReport(sessionId: string) {
    if (fake.state !== "ended") fake.end();
    const ended = await phase("ended");
    expect(ended.witness!.certificate, JSON.stringify(ended.ended)).not.toBeNull();
    expect(fake.errors).toEqual([]);
    return (await t.api("GET", `/api/sessions/${sessionId}/report`)).json;
  }

  const noLostContent = (report: any) => {
    expect(fake.certificate!.digestOnly).toEqual([]);
    expect(report.trust.caveats.join("\n")).not.toMatch(/never received the content/);
    expect(report.trust.level).toBe("witnessed-unknown-service");
  };

  it("resume, then the connection drops before share.resume arrives", async () => {
    const sessionId = await live();
    const backlog = await pausedWithBacklog(sessionId);
    fake.dropWhen = (sent) => sent.type === "share.resume";
    await t.api("POST", "/api/room/resume");
    await until(() => fake.dropped.length, (n) => n === 1, "the cut");
    await reconnected();
    await until(() => fake.feed.map((e) => e.seq), (seqs) => backlog.every((seq) => seqs.includes(seq)), "the backlog delivered after reconnecting");
    noLostContent(await endAndReport(sessionId));
  });

  it("resume, then the connection drops as the backlog's content is on its way", async () => {
    const sessionId = await live();
    const backlog = await pausedWithBacklog(sessionId);
    fake.dropWhen = (sent) => sent.type === "events" && sent.body.events.some((e: { seq: number }) => e.seq === backlog[0]);
    await t.api("POST", "/api/room/resume");
    await until(() => fake.dropped.length, (n) => n === 1, "the cut");
    await reconnected();
    await until(() => fake.feed.map((e) => e.seq), (seqs) => backlog.every((seq) => seqs.includes(seq)), "the backlog delivered after reconnecting");
    const report = await endAndReport(sessionId);
    noLostContent(report);
    // The service ended the pause when it heard share.resume, which here was before the cut.
    expect(fake.certificate!.pauses).toHaveLength(1);
  });

  it("the room ends while paused, and the connection drops as the backlog goes", async () => {
    const sessionId = await live();
    const backlog = await pausedWithBacklog(sessionId);
    fake.dropWhen = (sent) => sent.type === "events" && sent.body.events.some((e: { seq: number }) => e.seq === backlog[0]);
    fake.end();
    await until(() => fake.dropped.length, (n) => n === 1, "the cut");
    noLostContent(await endAndReport(sessionId));
  });

  it("session.final is lost: it goes again after reconnecting", async () => {
    const sessionId = await live();
    fake.dropWhen = (sent) => sent.type === "session.final";
    fake.end();
    await until(() => fake.dropped.length, (n) => n === 1, "the cut");
    const report = await endAndReport(sessionId);
    expect(fake.certificate!.eventCount).toBe(t.server.service.store.allEvents(sessionId).length);
    expect(report.trust.level).toBe("witnessed-unknown-service");
  });

  it("leave is lost: it goes again after reconnecting, and the room ends as candidate_left", async () => {
    const sessionId = await live();
    await edit(sessionId, "work.js");
    fake.dropWhen = (sent) => sent.type === "leave";
    await t.api("POST", "/api/room/leave");
    await until(() => fake.dropped.length, (n) => n === 1, "the cut");
    await until(() => fake.state, (state) => state === "ended", "the room ended by the resent leave");
    const report = await endAndReport(sessionId);
    expect(fake.certificate!.endReason).toBe("candidate_left");
    expect(fake.certificate!.eventCount).toBe(t.server.service.store.allEvents(sessionId).length);
    expect(report.trust.level).toBe("witnessed-unknown-service");
  });

  it("a pause that starts while offline: room.paused as content, then share.pause, then digests", async () => {
    const sessionId = await live();
    fake.refuseConnections = true;
    fake.drop();
    await until(view, (v) => v.connection.status === "reconnecting", "offline");
    await t.api("POST", "/api/room/pause");
    const offline = await edit(sessionId, "offline.js");
    fake.refuseConnections = false;
    await reconnected();
    await until(() => fake.ledger!.nextSeq, (n) => n > offline, "witnessed after reconnecting");
    const types = fake.received.map((sent) => sent.type);
    const pausedSeq = t.server.service.store.allEvents(sessionId).find((e) => e.type === "room.paused")!.seq;
    const pausedContent = fake.received.findIndex((sent) => sent.type === "events" && sent.body.events.some((e: { seq: number }) => e.seq === pausedSeq));
    expect(pausedContent).toBeGreaterThan(-1);
    expect(types.indexOf("share.pause")).toBeGreaterThan(pausedContent);
    expect(fake.received.some((sent) => sent.type === "digests" && sent.body.digests.some((d: { seq: number }) => d.seq === offline))).toBe(true);
    await t.api("POST", "/api/room/resume");
    await until(() => fake.feed.map((e) => e.seq), (seqs) => seqs.includes(offline), "the offline paused event's content");
    noLostContent(await endAndReport(sessionId));
  });

  it("a decline that is lost goes again after reconnecting", async () => {
    await t.api("POST", "/api/room/join", { code: CODE, displayName: "Sam Rivera", service: fake.origin });
    await phase("waiting");
    await fake.admit();
    await until(view, (v) => v.consent !== null, "consent");
    fake.dropWhen = (sent) => sent.type === "consent.decline";
    expect((await t.api("POST", "/api/room/decline")).json.phase).toBe("ended");
    await until(() => fake.state, (state) => state === "ended", "the room ended at the service");
    expect(fake.received.filter((sent) => sent.type === "consent.decline")).toHaveLength(1);
    expect(fake.certificate).toBeNull();
  });
});
