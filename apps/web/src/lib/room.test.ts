import type { FledgeEvent, RoomEndView } from "@fledge/core";
import { describe, expect, it } from "vitest";

import { feedRow } from "./feed.ts";
import vectors from "../../../../packages/core/test-vectors/join-codes.json" with { type: "json" };
import { consentView, DANA, descriptor, HASH_1, HASH_2, LEE, liveView, roomView, SAM } from "../test/roomFixtures.ts";
import {
  cleanServiceAddress,
  connectionText,
  describeChange,
  descriptorChange,
  displayNameProblem,
  END_TITLES,
  endFacts,
  fitCount,
  fileViewStatus,
  initialConsentScreen,
  joinCodeProblem,
  nextConsentScreen,
  normalizeJoinCode,
  personLabel,
  roomNotices,
  roomRoute,
  timerText,
} from "./room.ts";

describe("join codes", () => {
  it("normalise exactly as the shared vectors say", () => {
    for (const { input, code } of vectors.valid) expect(normalizeJoinCode(input), JSON.stringify(input)).toEqual({ ok: true, code });
    for (const { input, reason } of vectors.rejected) expect(normalizeJoinCode(input), JSON.stringify(input)).toEqual({ ok: false, reason });
  });

  it("forgive case, spaces and missing dashes, and explain what is wrong otherwise", () => {
    expect(normalizeJoinCode("flg 7k2 qxm")).toEqual({ ok: true, code: "FLG-7K2-QXM" });
    expect(normalizeJoinCode("7k2qxm")).toEqual({ ok: true, code: "FLG-7K2-QXM" });
    expect(joinCodeProblem("FLG-7K2-QXM")).toBeNull();
    expect(joinCodeProblem("FLG-7K2-QX")).toMatch(/six letters or digits/);
    expect(joinCodeProblem("ABC-7K2-QXM")).toMatch(/starts with FLG/);
    expect(joinCodeProblem("FLG-7K2-QX!")).toMatch(/never use/);
  });
});

describe("the join form's other fields", () => {
  it("checks the display name as the server does, after trimming", () => {
    expect(displayNameProblem("  Sam Rivera  ")).toBeNull();
    expect(displayNameProblem("   ")).toMatch(/Enter the name/);
    expect(displayNameProblem("x".repeat(65))).toMatch(/64 characters/);
    expect(displayNameProblem("Sam\u0007")).toMatch(/control characters/);
  });

  it("turns a typed address into an origin, adding https:// when no scheme was typed", () => {
    expect(cleanServiceAddress(" rooms.example.com/ ")).toBe("https://rooms.example.com");
    expect(cleanServiceAddress("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(cleanServiceAddress("")).toBe("");
  });
});

describe("where each phase is shown", () => {
  it("sends live and paused rooms to their workspace and everything else to the interview page", () => {
    expect(roomRoute(roomView({ phase: "idle" }))).toBeNull();
    for (const phase of ["joining", "connecting", "waiting", "consent", "starting", "ending", "ended"] as const) {
      expect(roomRoute(roomView({ phase }))).toBe("/interview");
    }
    expect(roomRoute(liveView())).toBe("/sessions/sess_1");
    expect(roomRoute(liveView({ phase: "paused" }))).toBe("/sessions/sess_1");
  });

  it("names people, marking the candidate as you", () => {
    expect(personLabel(SAM, SAM.id)).toBe("Sam Rivera (you)");
    expect(personLabel(DANA, SAM.id)).toBe("Dana Okafor, interviewer");
  });
});

describe("a consent request that changes while it is on screen", () => {
  it("says who joined or left and what else changed", () => {
    const before = descriptor();
    const joined = descriptor({ participants: [SAM, DANA, LEE], issuedAt: "2026-11-29T10:01:00.000Z" });
    const change = descriptorChange(before, joined);
    expect(change).toEqual({ joined: [LEE], left: [], other: [], verification: null });
    expect(describeChange(change)).toBe("Lee Park (observer) joined.");

    const worse = descriptor({ participants: [SAM], shared: { events: true, workspaceFiles: false }, retentionDays: 365 });
    const other = descriptorChange(before, worse);
    expect(other.left).toEqual([DANA]);
    expect(describeChange(other)).toBe("Dana Okafor (interviewer) left. Changed: whether interviewers may open files, how long the company keeps the data.");
    expect(describeChange(descriptorChange(before, descriptor({ issuedAt: "2026-11-29T11:00:00.000Z" })))).toBe("The request was issued again.");
    expect(descriptorChange(before, descriptor({ participants: [SAM, { ...DANA, role: "observer" }] })).other).toEqual(["someone's name or role"]);

    // The service's statement about the company changing is called out like a roster change.
    const unverified = descriptor({ company: { name: "Acme Robotics Ltd", verification: { status: "unverified" } } });
    const lost = descriptorChange(before, unverified);
    expect(lost.other).toEqual([]);
    expect(describeChange(lost)).toBe("The company's verification changed: it was domain acme-robotics.com checked; now it is not verified.");
    const renamed = descriptorChange(before, descriptor({ company: { ...before.company, name: "Acme Robotic Ltd" } }));
    expect(describeChange(renamed)).toBe("Changed: the company's name.");
  });

  it("remembers the descriptor it showed, and marks a replacement as a change", () => {
    const first = nextConsentScreen(initialConsentScreen, consentView().consent, 1000);
    expect(first).toMatchObject({ hash: HASH_1, previous: null, changedAt: null });
    expect(nextConsentScreen(first, consentView().consent, 2000)).toBe(first);
    const replaced = consentView(descriptor({ participants: [SAM, DANA, LEE] }));
    const second = nextConsentScreen(first, { ...replaced.consent!, descriptorHash: HASH_2 }, 3000);
    expect(second.hash).toBe(HASH_2);
    expect(second.previous).toEqual(first.descriptor);
    expect(second.changedAt).toBe(3000);
    // The first descriptor arriving after a moment without one is not a change.
    const waiting = nextConsentScreen(initialConsentScreen, null, 0);
    expect(nextConsentScreen(waiting, consentView().consent, 10)).toMatchObject({ previous: null, changedAt: null });
  });
});

describe("while live", () => {
  it("shows the timer as information, past zero too", () => {
    const end = Date.parse("2026-11-29T10:45:00.000Z");
    expect(timerText(null, end)).toBeNull();
    expect(timerText("2026-11-29T10:45:00.000Z", end - 125_000)).toEqual({ text: "2:05 left", over: false });
    expect(timerText("2026-11-29T10:45:00.000Z", end + 61_000)).toEqual({ text: "1:01 over", over: true });
    expect(timerText("2026-11-29T10:45:00.000Z", end - 3_725_000)?.text).toBe("1:02:05 left");
  });

  it("says what happens to the work while reconnecting", () => {
    const now = Date.parse("2026-11-29T10:10:00.000Z");
    const reconnecting = liveView({ connection: { status: "reconnecting", attempt: 2, nextAttemptAt: "2026-11-29T10:10:04.000Z", lastCloseCode: 1006 } });
    expect(connectionText(reconnecting, now)).toEqual({
      tone: "warn",
      text: "Connection to the room lost. Trying again in 4 s (attempt 2). Your work is still recorded here and is sent when the connection is back; it will arrive late.",
    });
    const waiting = roomView({ phase: "waiting", connection: { status: "reconnecting", attempt: 1, nextAttemptAt: null, lastCloseCode: 1006 } });
    expect(connectionText(waiting, now)?.text).toBe("Connection to the room lost. Trying again now.");
    expect(connectionText(liveView(), now)).toBeNull();
    expect(connectionText(liveView({ connection: { status: "closed", attempt: 0, nextAttemptAt: null, lastCloseCode: 4410 } }), now)?.tone).toBe("warn");
  });

  it("lists what is worth noticing once: arrivals, departures, questions, snippets and files", () => {
    const notices = roomNotices(liveView());
    expect(notices.map((notice) => notice.kind)).toEqual(["joined", "question", "snippet", "file", "file", "file"]);
    expect(notices[0]!.text).toBe("Lee Park (observer) joined the room");
    expect(notices.at(-1)!.text).toBe("Dana Okafor opened .env");
    expect(new Set(notices.map((notice) => notice.key)).size).toBe(notices.length);
    expect(fileViewStatus("ok")).toBe("shown");
    expect(fileViewStatus("secret")).toBe("secret file, nothing sent");
    expect(fileViewStatus("something_new")).toBe("something_new, nothing sent");
  });
});

describe("the end", () => {
  const reasons = Object.keys(END_TITLES) as Array<RoomEndView["reason"]>;

  it("has a title for every reason the API lists", () => {
    expect(reasons.sort()).toEqual(
      ["candidate_left", "declined", "denied", "expired", "interviewer_ended", "left_waiting", "lost", "service_ended", "stopped"].sort(),
    );
  });

  it("says nothing was shared when no session was made, whatever the reason", () => {
    for (const reason of reasons) {
      const facts = endFacts(roomView({ phase: "ended", ended: { reason, by: null, at: "2026-11-29T10:00:00.000Z", message: "x" } }));
      expect(facts).toEqual({ title: END_TITLES[reason], shared: "Nothing from your sessions was shared.", certificate: null });
    }
  });

  it("says whether a certificate came, and what its absence means", () => {
    const ended = (certificate: NonNullable<ReturnType<typeof liveView>["witness"]>["certificate"]) =>
      endFacts(
        liveView({
          phase: "ended",
          ended: { reason: "interviewer_ended", by: DANA, at: "2026-11-29T10:30:00.000Z", message: "Dana Okafor ended the interview." },
          witness: { sessionId: "sess_1", lastSeq: 40, sentThroughSeq: 40, receiptsThroughSeq: 40, contentPending: 0, certificate },
        }),
      );
    expect(ended({ status: "complete", eventCount: 41, issuedAt: "2026-11-29T10:30:02.000Z" })).toEqual({
      title: "The interviewer ended the interview",
      shared: "The room received the interview session up to event 40.",
      certificate: "Received, for 41 events.",
    });
    expect(ended(null).certificate).toBe("None came. The report counts as self-recorded.");
    expect(ended({ status: "broken", eventCount: 12, issuedAt: "2026-11-29T10:30:02.000Z" }).certificate).toMatch(/broke/);
  });
});

describe("room events in the session feed", () => {
  const event = (type: string, data: Record<string, unknown>) =>
    ({ v: 1, session: "s", seq: 5, ts: "2026-11-29T10:00:00.000Z", source: "room", type, provider: null, data, prev: null, hash: "h" }) as unknown as FledgeEvent;

  it("shows every room event the candidate's log records, so nothing recorded is hidden", () => {
    const rows = [
      feedRow(event("room.joined", { service: "Acme Rooms" })),
      feedRow(event("room.participant", { change: "joined", participant: LEE, rosterVersion: 2 })),
      feedRow(event("room.question", { messageId: "q", from: DANA, text: "Why?" })),
      feedRow(event("room.snippet", { messageId: "s", from: DANA, text: "x()", language: null })),
      feedRow(event("room.timer", { messageId: "t", from: DANA, endsAt: null })),
      feedRow(event("room.paused", {})),
      feedRow(event("room.resumed", { pausedMs: 1, eventsWhilePaused: 0 })),
      feedRow(event("room.file_viewed", { view: "file", path: ".env", by: DANA, status: "secret" })),
      feedRow(event("room.ended", { reason: "interviewer_ended", by: DANA })),
    ];
    expect(rows.map((row) => row && [row.kind, row.detail, row.actorLabel])).toEqual([
      ["room", "Agreed to share with Acme Rooms", "Room"],
      ["joined", "Lee Park", "Room"],
      ["asked", "Dana Okafor: Why?", "Room"],
      ["snip", "Dana Okafor: x()", "Room"],
      ["timer", "Dana Okafor cleared the timer", "Room"],
      ["pause", "Sharing paused", "Room"],
      ["resume", "Sharing resumed", "Room"],
      ["file", "Dana Okafor opened .env (nothing sent)", "Room"],
      ["end", "Interview ended", "Room"],
    ]);
  });

  it("names the company and what the service said about it when the log records them", () => {
    const company = (verification?: unknown) => ({ service: "Acme Rooms", consent: { company: verification === undefined ? { name: "Acme Robotics Ltd" } : { name: "Acme Robotics Ltd", verification } } });
    expect(feedRow(event("room.joined", company({ status: "verified", method: "dns", domain: "acme-robotics.com", verifiedAt: "2026-10-15T12:00:00.000Z" })))?.detail).toBe(
      "Agreed to share with Acme Robotics Ltd (domain acme-robotics.com verified by Acme Rooms)",
    );
    expect(feedRow(event("room.joined", company({ status: "unverified" })))?.detail).toBe("Agreed to share with Acme Robotics Ltd (not verified), through Acme Rooms");
    expect(feedRow(event("room.joined", company()))?.detail).toBe("Agreed to share with Acme Robotics Ltd (no verification recorded), through Acme Rooms");
  });
});

describe("fitting the roster into the room bar", () => {
  const more = (hidden: number) => (hidden === 4 ? 60 : 70);
  it("shows every name when all fit, otherwise whole names and the rest as a count", () => {
    expect(fitCount([100, 120, 80, 150], 500, 12, more)).toBe(4);
    expect(fitCount([100, 120, 80, 150], 406, 12, more)).toBe(3);
    expect(fitCount([100, 120, 80, 150], 405, 12, more)).toBe(2);
    // 100 + 12 + 120 + 12 + 70 = 314: two names and "and 2 more"
    expect(fitCount([100, 120, 80, 150], 314, 12, more)).toBe(2);
    expect(fitCount([100, 120, 80, 150], 313, 12, more)).toBe(1);
    expect(fitCount([400, 120], 300, 12, more)).toBe(0);
    expect(fitCount([], 0, 12, more)).toBe(0);
  });
});
