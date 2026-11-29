// The scripted room in mock mode walks through every phase the screens show, in order.
import type { RoomView } from "@fledge/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../api/errors.ts";
import { createMockClient } from "./mockClient.ts";
import { MOCK_ROOM_CODES, MOCK_ROOM_SCRIPT } from "./mockRoom.ts";

const SERVICE = "https://rooms.example.com";

async function settle<T>(promise: Promise<T>): Promise<T> {
  const done = promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await vi.advanceTimersByTimeAsync(1000);
  const result = await done;
  if ("error" in result) throw result.error;
  return result.value;
}

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await settle(promise);
    return "ok";
  } catch (error) {
    return error instanceof ApiError ? error.code : "other";
  }
};

describe("the mock interview room", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // The mock's latency is random; fix it so the script's steps land at known times.
    vi.spyOn(Math, "random").mockReturnValue(0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("has a room for each thing the service can say about the company, and for a service Fledge knows", async () => {
    const consentFor = async (code: string) => {
      const client = createMockClient();
      await settle(client.joinRoom({ code, displayName: "Sam Rivera", service: SERVICE }));
      await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.admit + MOCK_ROOM_SCRIPT.descriptor);
      return client.mockRoom.view();
    };
    const dns = await consentFor("FLG-7K2-QXM");
    expect(dns.consent!.descriptor!.company.verification).toMatchObject({ status: "verified", method: "dns", domain: "acme-robotics.com" });
    expect(dns.service!.keysPinned).toBe(false);
    expect((await consentFor(MOCK_ROOM_CODES.manual)).consent!.descriptor!.company.verification).toMatchObject({ status: "verified", method: "manual", domain: null });
    expect((await consentFor(MOCK_ROOM_CODES.manualDomain)).consent!.descriptor!.company.verification).toMatchObject({ method: "manual", domain: "acme-robotics.com" });
    expect((await consentFor(MOCK_ROOM_CODES.unverified)).consent!.descriptor!.company.verification).toEqual({ status: "unverified" });
    const pinned = await consentFor(MOCK_ROOM_CODES.pinned);
    expect(pinned.service!.keysPinned).toBe(true);
    expect(pinned.consent!.warnings).toEqual([]);

    const client = createMockClient();
    await settle(client.joinRoom({ code: MOCK_ROOM_CODES.verificationChanges, displayName: "Sam Rivera", service: SERVICE }));
    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.admit + MOCK_ROOM_SCRIPT.descriptor);
    const before = client.mockRoom.view().consent!;
    expect(before.descriptor!.company.verification.status).toBe("verified");
    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.verificationChanges);
    const after = client.mockRoom.view().consent!;
    expect(after.descriptorHash).not.toBe(before.descriptorHash);
    expect(after.descriptor!.company.verification).toEqual({ status: "unverified" });
  });

  it("joins, waits, asks for consent, changes the request, goes live and ends with a certificate", async () => {
    const client = createMockClient();
    const views: RoomView[] = [];
    client.mockRoom.subscribe((view) => views.push(view));
    expect((await settle(client.getRoom())).phase).toBe("idle");

    // The join answers at 420 ms; the waiting room opens 500 ms later, inside settle's second.
    expect((await settle(client.joinRoom({ code: "flg 7k2 qxm", displayName: "Sam Rivera", service: SERVICE }))).phase).toBe("connecting");
    expect(client.mockRoom.view()).toMatchObject({ phase: "waiting", company: { name: "Acme Robotics Ltd" }, roster: null });

    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.admit);
    expect(client.mockRoom.view()).toMatchObject({ phase: "consent", consent: null });
    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.descriptor);
    const first = client.mockRoom.view().consent!;
    expect(first.descriptor!.participants.map((p) => p.displayName)).toEqual(["Sam Rivera", "Dana Okafor"]);
    expect(first.warnings).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.someoneJoinsDuringConsent);
    const second = client.mockRoom.view().consent!;
    expect(second.descriptorHash).not.toBe(first.descriptorHash);
    expect(second.descriptor!.participants.map((p) => p.displayName)).toEqual(["Sam Rivera", "Dana Okafor", "Lee Park"]);
    expect(await codeOf(client.consentRoom(first.descriptorHash!))).toBe("room_consent_mismatch");

    expect((await settle(client.consentRoom(second.descriptorHash!))).phase).toBe("starting");
    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.start);
    const live = client.mockRoom.view();
    expect(live.phase).toBe("live");
    expect(live.timer).not.toBeNull();
    const sessionId = live.session!.id;
    const types = async () => (await settle(client.getEvents(sessionId, -1, 2000))).events.map((event) => event.type);
    expect((await types()).slice(0, 2)).toEqual(["session.start", "room.joined"]);

    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.colleagueJoins);
    const busy = client.mockRoom.view();
    expect(busy.questions).toHaveLength(1);
    expect(busy.snippets).toHaveLength(1);
    expect(busy.fileViews.map((file) => [file.path, file.status])).toEqual([
      [null, "ok"],
      ["src/refunds.js", "ok"],
      [".env", "secret"],
    ]);
    expect(busy.rosterChanges.map((change) => `${change.participant.displayName} ${change.change}`)).toEqual(["Priya Shah-Lindqvist joined"]);

    expect((await settle(client.pauseRoom())).phase).toBe("paused");
    await settle(client.writeFile(sessionId, { path: "src/refunds.js", content: "// while paused\n" }));
    expect(client.mockRoom.view().pause!.eventsWhilePaused).toBe(1);
    expect(client.mockRoom.view().witness!.contentPending).toBe(1);
    expect((await settle(client.resumeRoom())).phase).toBe("live");

    client.mockRoom.dropConnection();
    expect(client.mockRoom.view().connection.status).toBe("reconnecting");
    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.reconnect);
    expect(client.mockRoom.view().connection.status).toBe("open");

    client.mockRoom.endFromRoom("interviewer_ended");
    expect(client.mockRoom.view()).toMatchObject({ phase: "ending", ended: { reason: "interviewer_ended" } });
    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.certificate);
    const ended = client.mockRoom.view();
    expect(ended.phase).toBe("ended");
    expect(ended.witness!.certificate).toMatchObject({ status: "complete" });
    expect((await types()).slice(-2)).toEqual(["room.ended", "session.end"]);
    expect(await types()).toEqual(expect.arrayContaining(["room.question", "room.snippet", "room.timer", "room.file_viewed", "room.participant", "room.paused", "room.resumed"]));

    const report = await settle(client.getReport(sessionId));
    expect(report.trust.level).toBe("witnessed-unknown-service");
    expect(report.selfRecorded).toBe(false);
    expect(report.trust.caveats.some((caveat) => caveat.includes("paused"))).toBe(true);
    expect(report.trust.caveats.some((caveat) => caveat.includes("dropped"))).toBe(true);

    expect((await settle(client.dismissRoom())).phase).toBe("idle");
    expect(views.map((view) => view.phase)).toEqual(expect.arrayContaining(["connecting", "waiting", "consent", "starting", "live", "paused", "ending", "ended", "idle"]));
  });

  it("refuses a missing code, an unreachable service, a bad address and a second join", async () => {
    const client = createMockClient();
    expect(await codeOf(client.joinRoom({ code: MOCK_ROOM_CODES.missing, displayName: "Sam", service: SERVICE }))).toBe("room_code_invalid");
    expect(await codeOf(client.joinRoom({ code: "FLG-7K2-QX", displayName: "Sam", service: SERVICE }))).toBe("room_code_malformed");
    expect(await codeOf(client.joinRoom({ code: "FLG-7K2-QXM", displayName: "Sam", service: "https://offline.example.com" }))).toBe("room_service_error");
    expect(await codeOf(client.joinRoom({ code: "FLG-7K2-QXM", displayName: "Sam", service: "http://example.com" }))).toBe("room_service_invalid");
    expect(await codeOf(client.joinRoom({ code: "FLG-7K2-QXM", displayName: "Sam", service: SERVICE }))).toBe("ok");
    expect(await codeOf(client.joinRoom({ code: "FLG-7K2-QXM", displayName: "Sam", service: SERVICE }))).toBe("room_busy");
  });

  it("turns a candidate away, refuses a request, and declines or leaves without sharing", async () => {
    const client = createMockClient();
    await settle(client.joinRoom({ code: MOCK_ROOM_CODES.denied, displayName: "Sam", service: SERVICE }));
    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.connect + MOCK_ROOM_SCRIPT.admit);
    expect(client.mockRoom.view()).toMatchObject({ phase: "ended", ended: { reason: "denied" }, session: null });
    await settle(client.dismissRoom());

    await settle(client.joinRoom({ code: MOCK_ROOM_CODES.refused, displayName: "Sam", service: SERVICE }));
    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.connect + MOCK_ROOM_SCRIPT.admit + MOCK_ROOM_SCRIPT.descriptor);
    const refused = client.mockRoom.view();
    expect(refused.consent!.refused).toMatch(/would have to change this descriptor/);
    expect(await codeOf(client.consentRoom(refused.consent!.descriptorHash!))).toBe("room_consent_refused");
    expect((await settle(client.leaveRoom())).ended).toMatchObject({ reason: "candidate_left" });
    await settle(client.dismissRoom());

    await settle(client.joinRoom({ code: "FLG-7K2-QXM", displayName: "Sam", service: SERVICE }));
    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.connect + MOCK_ROOM_SCRIPT.admit + MOCK_ROOM_SCRIPT.descriptor);
    expect((await settle(client.declineRoom())).ended).toMatchObject({ reason: "declined" });
    await settle(client.dismissRoom());

    await settle(client.joinRoom({ code: "FLG-7K2-QXM", displayName: "Sam", service: SERVICE }));
    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.connect);
    expect((await settle(client.leaveRoom())).ended).toMatchObject({ reason: "left_waiting" });
  });

  it("leaving a live room ends the session and still brings a certificate; ending the session is leaving", async () => {
    const client = createMockClient();
    await settle(client.joinRoom({ code: "FLG-7K2-QXM", displayName: "Sam", service: SERVICE }));
    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.connect + MOCK_ROOM_SCRIPT.admit + MOCK_ROOM_SCRIPT.descriptor);
    await settle(client.consentRoom(client.mockRoom.view().consent!.descriptorHash!));
    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.start);
    const sessionId = client.mockRoom.view().session!.id;
    await settle(client.endSession(sessionId));
    expect(client.mockRoom.view()).toMatchObject({ phase: "ending", ended: { reason: "candidate_left" } });
    await vi.advanceTimersByTimeAsync(MOCK_ROOM_SCRIPT.certificate);
    expect(client.mockRoom.view().phase).toBe("ended");
    expect((await settle(client.getSession(sessionId))).status).toBe("ended");
  });
});
