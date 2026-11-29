// Every room screen rendered to static HTML for each state it has to handle, including the awkward
// ones: a request that changed while on screen, a refused request, reconnecting, every way a room
// ends, and names and questions too long for one line.
import type { ReactElement } from "react";
import type { RoomEndView, RoomView } from "@fledge/core";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { ApiError } from "../../api/errors.ts";
import { END_TITLES, initialConsentScreen, nextConsentScreen } from "../../lib/room.ts";
import { consentView, DANA, descriptor, DNS_VERIFIED, HASH_2, LEE, liveView, LONG_NAME, LONG_QUESTION, MANUAL_VERIFIED, roomView, SAM, UNVERIFIED } from "../../test/roomFixtures.ts";
import { ConsentSheet } from "./ConsentSheet.tsx";
import { RoomScreen } from "./InterviewPage.tsx";
import { joinErrorText, JoinInterview } from "./JoinInterview.tsx";
import { StaticRoomProvider } from "./RoomContext.tsx";
import { LeaveDialog, PauseDialog, RoomBar, RoomNoticeStrip, RoomPanel } from "./RoomWorkspace.tsx";
import { roomNotices } from "../../lib/room.ts";

const NOW = Date.parse("2026-11-29T10:10:00.000Z");
const noop = () => {};
const asyncNoop = async () => null;

function html(element: ReactElement, view: RoomView | null = null): string {
  return renderToStaticMarkup(
    <StaticRoomProvider view={view}>
      <MemoryRouter>{element}</MemoryRouter>
    </StaticRoomProvider>,
  );
}

/** The visible text, tags removed and entities decoded, for readable assertions. */
function text(markup: string): string {
  return markup
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function screen(view: RoomView, extra: Partial<Parameters<typeof RoomScreen>[0]> = {}): string {
  return html(
    <RoomScreen view={view} now={NOW} busy={null} error={null} onLeave={noop} onDismiss={asyncNoop} onConsent={noop} onDecline={noop} {...extra} />,
    view,
  );
}

const disabled = (button: { attrs: string }) => / disabled=""/.test(button.attrs);

/** The buttons in a piece of markup: [label, attributes]. */
function buttons(markup: string): Array<{ label: string; attrs: string }> {
  return [...markup.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map((match) => ({ attrs: match[1]!, label: text(match[2]!) }));
}

describe("joining", () => {
  it("asks for the code, the name and the service, filled from the server's default", () => {
    const markup = html(<JoinInterview />, roomView({ phase: "idle", defaultService: "https://rooms.acme.example" }));
    expect(text(markup)).toContain("Join a live interview");
    expect(markup).toContain('placeholder="FLG-7K2-QXM"');
    expect(markup).toContain('value="https://rooms.acme.example"');
    expect(text(markup)).toContain("Your name");
    expect(text(markup)).toContain("Joining sends the service the code, your name and Fledge's version.");
    expect(text(markup)).toContain("Nothing from your sessions is shared until you have read and agreed");
  });

  it("shows the room under way instead of the form", () => {
    expect(text(html(<JoinInterview />, roomView({ phase: "waiting" })))).toContain("Your interview with Acme Robotics Ltd is waiting for the interviewer to let you in.");
    expect(html(<JoinInterview />, liveView())).toContain('href="/sessions/sess_1"');
    expect(text(html(<JoinInterview />, roomView({ phase: "ended" })))).toContain("See how it ended");
  });

  it("explains a bad code, an unreachable service and a refused join", () => {
    const origin = "https://rooms.example.com";
    expect(joinErrorText(new ApiError("room_code_invalid", "That code does not work. Check it with the person who sent it.", 404), origin)).toBe(
      "That code does not work. Check it with the person who sent it.",
    );
    expect(joinErrorText(new ApiError("room_service_error", `Could not reach the rooms service at ${origin}: fetch failed`, 502), origin)).toBe(
      `Could not reach the rooms service at ${origin}: fetch failed Check the address, and that you are online.`,
    );
    expect(joinErrorText(new ApiError("room_service_invalid", "x", 400), origin)).toMatch(/must start with https:\/\//);
    expect(joinErrorText(new ApiError("room_rate_limited", "x", 429, { retryAfterMs: 4200 }), origin)).toBe("Too many tries. Try again in 5 s.");
    expect(joinErrorText(new ApiError("room_busy", "x", 409), origin)).toMatch(/already in an interview room/);
    expect(joinErrorText(new ApiError("network", "x", 0), origin)).toMatch(/Fledge server/);
  });
});

describe("connecting and waiting", () => {
  it("says nothing is shared while connecting, and offers to cancel", () => {
    const markup = screen(roomView({ phase: "connecting", company: null }));
    expect(text(markup)).toContain("Connecting to https://rooms.example.com. Nothing from your sessions is shared.");
    expect(buttons(markup).map((button) => button.label)).toEqual(["Cancel"]);
  });

  it("shows only the company in the waiting room, that nothing is shared, and a way to leave", () => {
    const markup = screen(roomView({ phase: "waiting" }));
    const words = text(markup);
    expect(words).toContain("Waiting for Acme Robotics Ltd to let you in");
    expect(words).toContain("Nothing from your sessions has been shared.");
    expect(words).toContain("under the name Sam Rivera");
    expect(words).not.toContain("Dana");
    expect(buttons(markup).map((button) => button.label)).toEqual(["Leave the waiting room"]);
  });

  it("shows a reconnect and the last error without blocking anything", () => {
    const markup = screen(
      roomView({
        phase: "waiting",
        connection: { status: "reconnecting", attempt: 1, nextAttemptAt: "2026-11-29T10:10:03.000Z", lastCloseCode: 1006 },
        lastError: { code: "connection", message: "socket hang up", at: "2026-11-29T10:09:58.000Z" },
      }),
    );
    expect(text(markup)).toContain("Connection to the room lost. Trying again in 3 s.");
    expect(text(markup)).toContain("socket hang up");
    expect(disabled(buttons(markup)[0]!)).toBe(false);
  });
});

describe("consent", () => {
  const sheet = (view: RoomView, extra: Partial<Parameters<typeof ConsentSheet>[0]> = {}) =>
    html(<ConsentSheet view={view} now={NOW} busy={null} error={null} onConsent={noop} onDecline={noop} onLeave={noop} {...extra} />, view);

  it("shows every field of the request, what is shared and what never is", () => {
    const words = text(sheet(consentView()));
    for (const expected of [
      "Acme Robotics Ltd asks you to share this interview",
      "Nothing has been shared yet.",
      "Who is in the room (2)",
      "Sam Rivera (you) candidate",
      "Dana Okafor interviewer",
      "Every event of a new interview session",
      "Interviewers may open files in the interview folder",
      "Your other sessions, the terminal screen, keystrokes, your screen, your clipboard",
      "pause is not off the record",
      "Acme Robotics Ltd keeps what you share for 30 days",
      "Fix the refund rounding bug",
      "Refunds over 100 are off by a penny.",
      "45 min time limit, shown to you but not enforced",
      "Any coding agent you would use at work.",
      "any agent",
      "Fledge Rooms (test)",
      "https://rooms.example.com",
      "Not built into Fledge.",
      "This copy of Fledge does not know Fledge Rooms (test)'s witness keys.",
    ]) {
      expect(words, expected).toContain(expected);
    }
  });

  it("shows who is asking next to the company name: the domain, who says so, or that nobody checked", () => {
    const at = (markup: string, needle: string) => text(markup).indexOf(needle);
    const dns = sheet(consentView());
    const words = text(dns);
    expect(words).toContain("Domain checked acme-robotics.com");
    expect(words).toContain("Fledge Rooms (test), a rooms service this copy of Fledge does not know, says it checked that this company controls acme-robotics.com, on 15 Oct 2026.");
    expect(words).toContain("This is that service's claim; Fledge has not checked it.");
    expect(words).toContain(`"Acme Robotics Ltd" is the company's own wording`);
    // Where the eye lands: right after the heading, before any warning or the terms.
    expect(at(dns, "Domain checked")).toBeGreaterThan(at(dns, "asks you to share this interview"));
    expect(at(dns, "Domain checked")).toBeLessThan(at(dns, "Before you decide"));
    expect(at(dns, "Domain checked")).toBeLessThan(at(dns, "Who is in the room"));

    const pinned = consentView(descriptor(), { service: { origin: "https://rooms.example.com", name: "Fledge Rooms (test)", keysPinned: true, keysProblem: null } });
    const pinnedBlock = text(/<section aria-label="Who is asking"[\s\S]*?<\/section>/.exec(sheet(pinned))![0]);
    expect(pinnedBlock).toContain("Fledge Rooms (test) checked that this company controls acme-robotics.com, on 15 Oct 2026.");
    expect(pinnedBlock).not.toContain("does not know");

    const manual = text(sheet(consentView(descriptor({ company: { name: "Acme Robotics Ltd", verification: MANUAL_VERIFIED } }))));
    expect(manual).toContain("Checked by hand by Fledge Rooms (test)");
    expect(manual).toContain("says its staff checked this company by hand on 20 Oct 2026. Fledge cannot see how they checked.");

    const unverifiedMarkup = sheet(consentView(descriptor({ company: { name: "Acme Robotics Ltd", verification: UNVERIFIED } })));
    const unverified = text(unverifiedMarkup);
    expect(unverified).toContain("Not verified");
    expect(unverified).toContain("Nobody has checked who this company is.");
    expect(unverified).toContain("That is common for a small company.");
    // Not an alarm: no concern colour on the statement, and both answers still equal.
    const block = /<section aria-label="Who is asking"[\s\S]*?<\/section>/.exec(unverifiedMarkup)![0];
    expect(block).not.toContain("concern");
    const answers = buttons(unverifiedMarkup);
    expect(answers.map((button) => button.label)).toEqual(["Agree and start", "Decline"]);
    expect(answers.some(disabled)).toBe(false);
  });

  it("shows a change of verification while the sheet is open like a roster change", () => {
    const first = nextConsentScreen(initialConsentScreen, consentView().consent, Date.now());
    const changed = consentView(descriptor({ company: { name: "Acme Robotics Ltd", verification: UNVERIFIED } }));
    const view = { ...changed, consent: { ...changed.consent!, descriptorHash: HASH_2 } };
    const words = text(sheet(view, { initialScreen: first }));
    expect(words).toContain("The request changed while you were reading it");
    expect(words).toContain("The company's verification changed: it was domain acme-robotics.com checked; now it is not verified.");
  });

  it("says plainly when interviewers may not open files, and lists allowed agents", () => {
    const words = text(sheet(consentView(descriptor({ shared: { events: true, workspaceFiles: false }, agentPolicy: { summary: "Claude Code only.", allowed: ["claude"] }, retentionDays: 1 }))));
    expect(words).toContain("Interviewers cannot open your files.");
    expect(words).toContain("allowed: claude");
    expect(words).toContain("for 1 day after");
  });

  it("offers agree and decline with equal weight, and nothing else", () => {
    const answers = buttons(sheet(consentView()));
    expect(answers.map((button) => button.label)).toEqual(["Agree and start", "Decline"]);
    const classOf = (attrs: string) => /class="([^"]*)"/.exec(attrs)![1];
    expect(classOf(answers[0]!.attrs)).toBe(classOf(answers[1]!.attrs));
    expect(answers.some(disabled)).toBe(false);
  });

  it("waits for the request with decline still possible", () => {
    const markup = sheet(consentView(null));
    expect(text(markup)).toContain("Waiting for the room to send what it asks you to agree to");
    const [agree, decline] = buttons(markup);
    expect(disabled(agree!)).toBe(true);
    expect(disabled(decline!)).toBe(false);
  });

  it("shows what changed when the request is replaced, holds agreeing a moment, and agrees to the new one", () => {
    const first = nextConsentScreen(initialConsentScreen, consentView().consent, Date.now());
    const changed = consentView(descriptor({ participants: [SAM, DANA, LEE] }));
    const view = { ...changed, consent: { ...changed.consent!, descriptorHash: HASH_2 } };
    const markup = sheet(view, { initialScreen: first });
    const words = text(markup);
    expect(words).toContain("The request changed while you were reading it");
    expect(words).toContain("Lee Park (observer) joined.");
    expect(words).toContain("Who is in the room (3)");
    const [agree, decline] = buttons(markup);
    expect(agree!.label).toBe("Agree to the new request");
    expect(disabled(agree!)).toBe(true);
    expect(disabled(decline!)).toBe(false);
  });

  it("says when the answer crossed a newer request", () => {
    const markup = sheet(consentView(), { error: new ApiError("room_consent_mismatch", "newer", 409) });
    expect(text(markup)).toContain("The room sent a newer request before your answer reached it.");
  });

  it("offers only leaving for a refused request, with the reason", () => {
    const view = consentView();
    const refused = { ...view, consent: { ...view.consent!, refused: "The descriptor names a different interview from the one you joined." } };
    const markup = sheet(refused);
    expect(text(markup)).toContain("Fledge cannot let you agree to this request");
    expect(text(markup)).toContain("The descriptor names a different interview from the one you joined.");
    expect(buttons(markup).map((button) => button.label)).toEqual(["Leave"]);

    const unreadable = consentView(null, { consent: { descriptor: null, descriptorHash: null, receivedAt: "2026-11-29T10:00:00.000Z", refused: "This version of Fledge cannot read it.", warnings: [] } });
    const second = sheet(unreadable);
    expect(text(second)).toContain("This version of Fledge cannot read it.");
    expect(buttons(second).map((button) => button.label)).toEqual(["Leave"]);
  });

  it("keeps long names and long task text on the page", () => {
    const long = descriptor({ participants: [SAM, { ...DANA, displayName: LONG_NAME }], company: { name: LONG_NAME, verification: { ...DNS_VERIFIED, domain: "a-very-long-company-domain-name-label.with-another-long-label-for-wrapping.example" } }, task: { title: LONG_NAME, summary: LONG_QUESTION, timeLimitMinutes: null } });
    const markup = sheet(consentView(long));
    expect(text(markup)).toContain(LONG_NAME);
    expect(text(markup)).toContain("no time limit");
    expect(markup).toContain("overflow-wrap:anywhere");
  });
});

describe("starting, ending and ended", () => {
  it("says the session is being made while starting", () => {
    expect(text(screen(roomView({ phase: "starting" })))).toContain("Making a new folder and a new session for the interview.");
  });

  it("shows the rest of the log going out and lets the candidate stop waiting", () => {
    const markup = screen(
      liveView({
        phase: "ending",
        ended: { reason: "interviewer_ended", by: DANA, at: "2026-11-29T10:30:00.000Z", message: "Dana Okafor ended the interview." },
        witness: { sessionId: "sess_1", lastSeq: 40, sentThroughSeq: 38, receiptsThroughSeq: 30, contentPending: 0, certificate: null },
      }),
    );
    const words = text(markup);
    expect(words).toContain("Dana Okafor ended the interview.");
    expect(words).toContain("recorded events 0 to 40 sent to 38 signed for to 30 certificate waiting");
    expect(words).toContain("without a certificate the report counts as self-recorded");
    expect(buttons(markup).map((button) => button.label)).toEqual(["Stop waiting"]);
  });

  const reasons = Object.keys(END_TITLES) as Array<RoomEndView["reason"]>;

  it.each(reasons)("ends with reason %s before consent: says nothing was shared, offers Done", (reason) => {
    const markup = screen(roomView({ phase: "ended", ended: { reason, by: null, at: "2026-11-29T10:00:00.000Z", message: `Message for ${reason}.` } }));
    const words = text(markup);
    expect(words).toContain(END_TITLES[reason]);
    expect(words).toContain(`Message for ${reason}.`);
    expect(words).toContain("Nothing from your sessions was shared.");
    expect(buttons(markup).map((button) => button.label)).toEqual(["Done"]);
    expect(markup).not.toContain("/report");
  });

  it.each(reasons)("ends with reason %s after consent: says whether a certificate came and links the report", (reason) => {
    const markup = screen(
      liveView({
        phase: "ended",
        ended: { reason, by: null, at: "2026-11-29T10:30:00.000Z", message: `Message for ${reason}.` },
        witness: { sessionId: "sess_1", lastSeq: 40, sentThroughSeq: 40, receiptsThroughSeq: 40, contentPending: 0, certificate: reason === "stopped" ? null : { status: "complete", eventCount: 41, issuedAt: "2026-11-29T10:30:02.000Z" } },
      }),
    );
    const words = text(markup);
    expect(words).toContain(END_TITLES[reason]);
    expect(words).toContain(reason === "stopped" ? "None came. The report counts as self-recorded." : "Received, for 41 events.");
    expect(markup).toContain('href="/sessions/sess_1/report"');
    if (reason === "stopped") {
      expect(words).toContain("Still recording on this machine only.");
      expect(markup).toContain('href="/sessions/sess_1"');
    }
  });
});

describe("the room in the workspace", () => {
  it("keeps everyone in the room visible in the bar, with who is away", () => {
    const words = text(html(<RoomBar view={liveView()} busy={false} onPause={noop} onResume={noop} onOpenPanel={noop} />));
    expect(words).toContain("Shared live with Acme Robotics Ltd");
    for (const part of ["In the room (3)", "Sam Rivera you", "Dana Okafor interviewer", "Lee Park observer", "away"]) expect(words).toContain(part);
    expect(words).toMatch(/timer \d+:\d\d(:\d\d)? (left|over)/);
    expect(words).toContain("Pause sharing");
  });

  it("shows pause in the bar and offers resume", () => {
    const words = text(html(<RoomBar view={liveView({ phase: "paused", pause: { since: "2026-11-29T10:09:00.000Z", eventsWhilePaused: 3 } })} busy={false} onPause={noop} onResume={noop} onOpenPanel={noop} />));
    expect(words).toContain("Sharing paused");
    expect(words).toContain("Resume sharing");
    expect(words).not.toContain("Pause sharing");
  });

  it("says the work is kept while reconnecting", () => {
    const view = liveView({ connection: { status: "reconnecting", attempt: 1, nextAttemptAt: new Date(Date.now() + 5000).toISOString(), lastCloseCode: 1006 } });
    const markup = html(<RoomBar view={view} busy={false} onPause={noop} onResume={noop} onOpenPanel={noop} />);
    expect(text(markup)).toMatch(/Reconnecting ?, your work is kept/);
    expect(markup).toMatch(/title="Connection to the room lost\. Trying again in \d s\. Your work is still recorded here/);
  });

  it("calls out the newest arrival, question or file view", () => {
    const notices = roomNotices(liveView());
    const words = text(html(<RoomNoticeStrip notices={notices} onShow={noop} onDismiss={noop} />));
    expect(words).toContain("Dana Okafor opened .env");
    expect(words).toContain("and 5 more");
    expect(words).not.toContain("mores");
    expect(text(html(<RoomNoticeStrip notices={[]} onShow={noop} onDismiss={noop} />))).toBe("");
  });

  it("repeats who is asking in the Interview tab", () => {
    const words = text(html(<RoomPanel view={liveView()} onPause={noop} onResume={noop} busy={false} error={null} />, liveView()));
    expect(words).toContain("Interview with Acme Robotics Ltd");
    expect(words).toContain(
      "Domain checked. Fledge Rooms (test), a rooms service this copy of Fledge does not know, says it checked that this company controls acme-robotics.com, on 15 Oct 2026.",
    );
  });

  it("keeps questions, snippets with a copy button and a caution, and every file viewed", () => {
    const view = liveView({
      questions: [
        { messageId: "q1", from: DANA, text: "Why not a decimal library?", sentAt: "2026-11-29T10:06:00.000Z", seq: 7 },
        { messageId: "q2", from: { ...DANA, displayName: LONG_NAME }, text: LONG_QUESTION, sentAt: "2026-11-29T10:07:00.000Z", seq: 8 },
      ],
    });
    const markup = html(<RoomPanel view={view} busy={false} error={null} onPause={noop} onResume={noop} />);
    const words = text(markup);
    expect(words).toContain("Why not a decimal library?");
    expect(words).toContain(LONG_QUESTION.trim());
    expect(words.indexOf(LONG_QUESTION.slice(0, 40))).toBeLessThan(words.indexOf("Why not a decimal library?"));
    expect(markup).toContain("whitespace-pre-wrap");
    expect(words).toContain("Fledge never runs or applies a snippet. Read it before you use it, and do not run what you do not understand.");
    expect(words).toContain("assert.equal(refund(100.05), 100.05);");
    expect(buttons(markup).map((button) => button.label)).toContain("Copy");
    expect(words).toContain("Dana Okafor listed your files");
    expect(words).toContain("Dana Okafor opened src/refunds.js shown");
    expect(words).toContain("Dana Okafor opened .env secret file, nothing sent");
    expect(words).toContain("Lee Park (observer) joined");
    expect(words).toContain("It is information only; nothing happens at zero.");
  });

  it("tells the truth about pause in the panel and the dialog", () => {
    const paused = liveView({ phase: "paused", pause: { since: "2026-11-29T10:09:00.000Z", eventsWhilePaused: 3 }, witness: { sessionId: "sess_1", lastSeq: 15, sentThroughSeq: 15, receiptsThroughSeq: 15, contentPending: 3, certificate: null } });
    const panel = text(html(<RoomPanel view={paused} busy={false} error={null} onPause={noop} onResume={noop} />));
    expect(panel).toContain("Sharing is paused");
    expect(panel).toContain("3 so far");
    expect(panel).toContain("Pause is not off the record");
    expect(panel).toContain("3 sent as hashes only, content follows");
    const dialog = text(html(<PauseDialog open busy={false} error={null} onClose={noop} onConfirm={noop} />));
    expect(dialog).toContain("Pause is not off the record. Fledge keeps recording, and everything is sent in full when you resume or when the interview ends.");
    expect(dialog).toContain("Keep sharing");
  });

  it("says what leaving does before it happens", () => {
    const dialog = text(html(<LeaveDialog open busy={false} error={null} onClose={noop} onConfirm={noop} />));
    expect(dialog).toContain("This ends the interview for everyone.");
    expect(dialog).toContain("waits for the service's certificate");
    expect(dialog).toContain("Stay");
    expect(dialog).toContain("Leave and end it");
  });
});
