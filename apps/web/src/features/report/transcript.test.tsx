// The report's "What happened": a session without room events renders exactly as it did before
// room events were added (a file snapshot taken from the earlier code), and a room session shows
// what the room did, in place, quieter than the work.
import { scoreSession, type FledgeEvent } from "@fledge/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { groupTurns } from "../../lib/turns.ts";
import { cartScenario } from "../../mock/cartScenario.ts";
import { LogBuilder } from "../../mock/logBuilder.ts";
import { Transcript } from "./Transcript.tsx";

const START = Date.parse("2026-11-01T09:00:00.000Z");

describe("the transcript of a session without a room", () => {
  it("renders exactly as before", async () => {
    const events = cartScenario("c2a51f87-0b9e-4d3a-8c71-6e4f9d20b13a", START);
    const report = scoreSession(
      {
        id: "c2a51f87-0b9e-4d3a-8c71-6e4f9d20b13a",
        title: "Fix cart total rounding",
        workspaceRoot: "shop-cart",
        workspaceName: "shop-cart",
        provider: "claude",
        agents: [],
        model: null,
        createdAt: new Date(START).toISOString(),
        firstActivityAt: null,
        endedAt: events.at(-1)!.ts,
        status: "ended",
        eventCount: events.length,
        lastSeq: events.at(-1)!.seq,
        hasGap: false,
        startHeadSha: null,
        taskId: null,
        taskTitle: null,
      },
      events,
    );
    const turns = groupTurns(events, report.keyMoments);
    const markup = renderToStaticMarkup(<Transcript turns={turns} startMs={START} notes={new Map()} />);
    await expect(markup.replaceAll("><", ">\n<")).toMatchFileSnapshot("./__snapshots__/transcript-no-room.html");
  });
});

const DANA = { id: "p_dana", role: "interviewer", displayName: "Dana Okafor" };
const SAM = { id: "p_sam", role: "candidate", displayName: "Sam Rivera" };

/** A short interview: consent, two prompts, a question, a run of file views, a pause, a timer, the end. */
function roomSession() {
  const log = new LogBuilder("s_room", START);
  log.push("session.start", "system", null, { title: "Interview", workspaceRoot: "<workspace>", provider: null, model: null, task: null, headSha: null }, 0);
  log.push("room.joined", "room", null, {
    interviewId: "iv_1",
    service: "Acme Rooms",
    participantId: "p_sam",
    consentHash: "a".repeat(64),
    consent: { company: { name: "Acme Robotics Ltd" }, participants: [SAM, DANA], shared: { events: true, workspaceFiles: true }, retentionDays: 30 },
  }, 1);
  log.push("room.timer", "room", null, { messageId: "t1", from: DANA, endsAt: new Date(START + 45 * 60_000).toISOString() }, 2);
  log.push("prompt.submitted", "user", "claude", { itemId: null, text: "Find the rounding bug.", chars: 22, intent: "prompt" }, 60);
  log.push("file.edit", "agent", "claude", { itemId: null, path: "src/refunds.js", additions: 2, deletions: 1, diff: null, actor: "agent" }, 90);
  log.push("room.question", "room", null, { messageId: "q1", from: DANA, text: LONG }, 100);
  for (const [index, path] of ["src/a.js", "src/b.js", "src/c.js", "src/d.js", ".env"].entries()) {
    log.push("room.file_viewed", "room", null, { view: "file", path, by: DANA, status: path === ".env" ? "secret" : "ok" }, 110 + index);
  }
  log.push("room.file_viewed", "room", null, { view: "tree", path: null, by: DANA, status: "ok" }, 116);
  log.push("command.run", "user", null, { itemId: null, command: "npm test", exitCode: 0, failed: false, durationMs: 900, output: "" }, 120);
  log.push("room.file_viewed", "room", null, { view: "file", path: "src/refunds.js", by: DANA, status: "ok" }, 125);
  log.push("room.paused", "room", null, {}, 130);
  log.push("prompt.submitted", "user", "claude", { itemId: null, text: "Add a test.", chars: 11, intent: "prompt" }, 140);
  log.push("room.resumed", "room", null, { pausedMs: 72_000, eventsWhilePaused: 4 }, 202);
  log.push("room.participant", "room", null, { change: "joined", participant: { id: "p_lee", role: "observer", displayName: "Lee Park" }, rosterVersion: 3 }, 210);
  log.push("room.snippet", "room", null, { messageId: "s1", from: DANA, text: "assert.equal(refund(100.05, 1), 100.05);", language: "js" }, 220);
  log.push("room.ended", "room", null, { reason: "interviewer_ended", by: DANA }, 300);
  log.push("session.end", "system", null, { reason: "room_ended" }, 301);
  return log.events;
}

const LONG = `${"Why do refunds over 100 come out a penny short, and how would you confirm the cause before changing anything? ".repeat(6)}Thanks.`;

describe("room events in the transcript", () => {
  it("puts each in the turn in progress when it was recorded, where it happened among the work", () => {
    const turns = groupTurns(roomSession(), []);
    expect(turns.map((turn) => turn.number)).toEqual([0, 1, 2]);
    const [start, first, second] = turns;
    expect(start!.room!.map((entry) => entry.kind)).toEqual(["consent", "timer"]);
    expect(start!.room![0]!.text).toBe(
      // Recorded before company verification existed: shown as not stated, never as "not verified".
      "The candidate agreed to share this session with Acme Robotics Ltd (no verification recorded) through Acme Rooms. In the room: Sam Rivera (candidate), Dana Okafor (interviewer). Interviewers could open files; kept 30 days.",
    );
    expect(start!.room![1]!.text).toBe("Dana Okafor set the timer to end 45:00 into the session. It enforces nothing.");

    // Turn 1: the edit, then the question and the file views, then the command, then one more view, then the pause.
    expect(first!.lines.map((line) => line.kind)).toEqual(["edit", "run"]);
    expect(first!.room!.map((entry) => [entry.kind, entry.at])).toEqual([
      ["question", 1],
      ["files", 1],
      ["files", 2],
      ["paused", 2],
    ]);
    const question = first!.room![0]!;
    expect(question.kind === "question" && question.text).toBe(LONG);
    expect(first!.room![1]!.text).toBe("Dana Okafor opened 5 files: src/a.js, src/b.js, src/c.js and 2 more; listed the files (1 not sent)");
    expect(first!.room![2]!.text).toBe("Dana Okafor opened src/refunds.js");
    // The pause began in turn 1 and ended in turn 2; its length is on the pause.
    expect(first!.room![3]!.text).toBe("Sharing paused for 1 min; 4 events recorded meanwhile, sent in full on resume.");
    expect(second!.room!.map((entry) => entry.kind)).toEqual(["resumed", "joined", "snippet", "ended"]);
    expect(second!.room![1]!.text).toBe("Lee Park (observer) joined the room.");
    expect(second!.room![3]!.text).toBe("Dana Okafor ended the interview.");
  });

  it("names what the service said about the company in the consent line", () => {
    const withVerification = (verification: unknown) =>
      roomSession().map((event) =>
        event.type === "room.joined"
          ? { ...event, data: { ...event.data, consent: { ...(event.data.consent as object), company: { name: "Acme Robotics Ltd", verification } } } }
          : event,
      ) as FledgeEvent[];
    const consentLine = (verification: unknown) => groupTurns(withVerification(verification), [])[0]!.room![0]!.text;
    expect(consentLine({ status: "verified", method: "dns", domain: "acme-robotics.com", verifiedAt: "2026-10-15T12:00:00.000Z" })).toMatch(
      /^The candidate agreed to share this session with Acme Robotics Ltd \(domain acme-robotics\.com verified by Acme Rooms\) through Acme Rooms\./,
    );
    expect(consentLine({ status: "verified", method: "manual", domain: null, verifiedAt: "2026-10-15T12:00:00.000Z" })).toContain(
      "with Acme Robotics Ltd (verified by hand by Acme Rooms) through Acme Rooms.",
    );
    expect(consentLine({ status: "unverified" })).toContain("with Acme Robotics Ltd (not verified) through Acme Rooms.");
  });

  it("says a pause that never ended was not resumed, and keeps turns without room events unchanged", () => {
    const events = roomSession().filter((event) => event.type !== "room.resumed");
    const paused = groupTurns(events, []).flatMap((turn) => turn.room ?? []).find((entry) => entry.kind === "paused");
    expect(paused?.text).toBe("Sharing paused; not resumed before the room ended.");
    const plain = groupTurns(roomSession().filter((event) => !event.type.startsWith("room.")), []);
    expect(plain.every((turn) => !("room" in turn))).toBe(true);
  });

  it("renders room entries apart from the work, with the full question and snippet", () => {
    const turns = groupTurns(roomSession(), []);
    const markup = renderToStaticMarkup(<Transcript turns={turns} startMs={START} notes={new Map()} />);
    expect(markup).toContain('data-room="question"');
    expect(markup).toContain("Dana Okafor asked:");
    expect(markup.replaceAll("&#x27;", "'")).toContain(LONG.trim());
    expect(markup).toContain("Dana Okafor offered a snippet (js):");
    expect(markup).toContain("assert.equal(refund(100.05, 1), 100.05);");
    expect(markup).toContain("Room: ");
    // Lines and room entries keep their order: edit, question, files, run, files, pause.
    const order = [...markup.matchAll(/data-room="(\w+)"|<span class="w-14 shrink-0 text-ink-3">(\w+)</g)].map((match) => match[1] ?? match[2]);
    expect(order.slice(0, 8)).toEqual(["consent", "timer", "edit", "question", "files", "run", "files", "paused"]);
  });

  it("places room entries after a turn's reads line", () => {
    const events = roomSession();
    const log = new LogBuilder("s_read", START);
    for (const event of events.slice(0, 4)) log.push(event.type, event.source, event.provider, event.data, (Date.parse(event.ts) - START) / 1000);
    log.push("tool.call", "agent", "claude", { itemId: null, tool: "Read", kind: "search", input: { file_path: "src/refunds.js" } }, 70);
    log.push("room.question", "room", null, { messageId: "q9", from: DANA, text: "Why?" }, 80);
    const [, turn] = groupTurns(log.events, []);
    expect(turn!.lines.map((line) => line.kind)).toEqual(["read"]);
    expect(turn!.room!.map((entry) => entry.at)).toEqual([1]);
  });
});
