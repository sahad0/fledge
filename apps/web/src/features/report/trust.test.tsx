import type { ReportTrust } from "@fledge/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { trustLabel, trustOf, trustTitle } from "../../lib/report.ts";
import { TrustSection } from "./Trust.tsx";

const SELF: ReportTrust = {
  level: "self-recorded",
  reasons: ["Recorded on the candidate's own machine. No third party witnessed it."],
  caveats: [],
  failure: null,
  signedBy: null,
  check: "none",
};

const WITNESSED: ReportTrust = {
  level: "witnessed",
  reasons: ["Fledge Rooms received events 0 to 40 as they were recorded and signed for each (key 0123456789abcdef). This shows when each event existed and that none changed since; it does not show the work was done as it appears."],
  caveats: [
    "2 events reached the witness more than 30 s after it was recorded (up to 41 s), for example after the candidate was offline. Their content could have been prepared before the witness saw it.",
    "Live sharing was paused 1 time for 1 min 12 s in all. The witness still received the hash of each of the 4 events recorded meanwhile, but interviewers did not see them live.",
    "The candidate's connection to the room dropped 1 time.",
  ],
  failure: null,
  signedBy: { service: "Fledge Rooms", pinned: true, origin: null },
};

const UNKNOWN: ReportTrust = {
  level: "witnessed-unknown-service",
  reasons: ['Signed by a rooms service this copy of Fledge does not know: http://127.0.0.1:8099, calling itself "Test Rooms".', "Anyone can run such a service."],
  caveats: [],
  failure: null,
  signedBy: { service: "Test Rooms", pinned: false, origin: "http://127.0.0.1:8099" },
};

const FAILED: ReportTrust = {
  level: "self-recorded",
  reasons: ["A witness section is attached but does not verify, so the log counts as self-recorded: bad signature on receipt 3."],
  caveats: [],
  failure: { code: "bad_signature", seq: 3, message: "bad signature on receipt 3" },
  signedBy: null,
  check: "failed",
};

/** A clean Fledge opening a witnessed file from a service it has never joined. */
const UNCHECKED: ReportTrust = {
  level: "self-recorded",
  reasons: ["This copy of Fledge cannot check the witness: it does not know the rooms service that signed this log, so it has no key to check the signatures with. The log itself is intact: its own tamper check passed. Without a witness it can check, Fledge counts the log as self-recorded."],
  caveats: [],
  failure: { code: "unknown_key", seq: null, message: "The witness certificate is signed with a key this copy of Fledge does not trust." },
  signedBy: null,
  check: "unchecked",
};

const text = (trust: ReportTrust) =>
  renderToStaticMarkup(<TrustSection trust={trust} />)
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();

describe("the report's trust", () => {
  it("labels each level plainly in the meta line, never more certain than it is", () => {
    expect(trustLabel(SELF)).toEqual({ text: "self-recorded", tone: "plain" });
    expect(trustLabel(WITNESSED)).toEqual({ text: "witnessed by Fledge Rooms", tone: "plain" });
    expect(trustLabel(UNKNOWN)).toEqual({ text: "signed by a service Fledge does not know", tone: "concern" });
    expect(trustLabel(FAILED)).toEqual({ text: "self-recorded, witness check failed", tone: "concern" });
    expect(trustLabel({ ...WITNESSED, level: "hosted" }).text).toBe("hosted by Fledge Rooms");
    expect(trustTitle(UNKNOWN)).toBe("Witnessed by a service Fledge does not know");
  });

  it("treats a report from before trust existed as self-recorded", () => {
    expect(trustOf({})).toEqual(SELF);
    expect(trustOf({ trust: WITNESSED })).toBe(WITNESSED);
  });

  it("shows a self-recorded log as it always was: the level and its one reason", () => {
    const words = text(SELF);
    expect(words).toBe("How this was recorded Self-recorded Recorded on the candidate's own machine. No third party witnessed it.");
  });

  it("shows who signed, the reasons, every caveat, and what witnessing does not show", () => {
    const words = text(WITNESSED);
    expect(words).toContain("Witnessed by Fledge Rooms");
    expect(words).toContain("signed by Fledge Rooms · keys built into Fledge");
    for (const caveat of WITNESSED.caveats) expect(words).toContain(caveat);
    expect(words).toContain("It does not show the work was done as it appears");
  });

  it("names an unknown service and where its keys came from", () => {
    const words = text(UNKNOWN);
    expect(words).toContain("keys fetched from http://127.0.0.1:8099, not built into Fledge");
    expect(words).toContain("Anyone can run such a service.");
  });

  it("does not read an unknown signer as tampering: plain words, no warning", () => {
    expect(trustLabel(UNCHECKED)).toEqual({ text: "self-recorded, witness not checkable here", tone: "plain" });
    // A report saved before `check` existed is read the same way from its failure.
    const { check: _check, ...older } = UNCHECKED;
    expect(trustLabel(older)).toEqual({ text: "self-recorded, witness not checkable here", tone: "plain" });
    expect(trustLabel({ ...FAILED, check: undefined })).toEqual({ text: "self-recorded, witness check failed", tone: "concern" });
    const markup = renderToStaticMarkup(<TrustSection trust={UNCHECKED} />);
    expect(markup).not.toContain("text-concern");
    const words = text(UNCHECKED);
    expect(words).toContain("Witness not checked here: this copy of Fledge does not know the service that signed it. The log itself is intact.");
    expect(words).not.toMatch(/failed|Warning/);
  });

  it("flags a witness that failed its check", () => {
    const words = text(FAILED);
    expect(words).toContain("Warning: The witness check failed at event 3 (bad_signature).");
    expect(words).not.toContain("It does not show the work was done");
  });
});
