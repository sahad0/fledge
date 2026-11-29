import { describe, expect, it } from "vitest";

import {
  CANDIDATE_INBOUND_TYPES,
  CANDIDATE_OUTBOUND_TYPES,
  INTERVIEWER_ONLY_TYPES,
  parseRoomMessage,
  RESERVED_TYPES,
  ROOM_LIMITS,
  STAFF_OUTBOUND_TYPES,
  WorkspacePath,
} from "./messages.ts";
import { generateJoinCode, isCanonicalJoinCode, JOIN_CODE_ALPHABET, normalizeJoinCode } from "./joinCode.ts";

const envelope = (type: string, body: unknown, id = "m1") => JSON.stringify({ v: 1, type, id, body });
const from = { id: "p_int1", role: "interviewer", displayName: "Dana" };

describe("what the candidate app accepts", () => {
  it("is exactly this list; adding to it needs a review against the protocol invariant", () => {
    expect([...CANDIDATE_INBOUND_TYPES].sort()).toEqual(
      [
        "admission",
        "certificate",
        "consent.request",
        "error",
        "files.list",
        "files.read",
        "ping",
        "question",
        "receipts",
        "room.ended",
        "roster",
        "snippet",
        "state",
        "timer",
        "welcome",
      ].sort(),
    );
  });

  it("refuses reserved later-phase types and unknown types", () => {
    for (const type of RESERVED_TYPES) {
      expect(parseRoomMessage("toCandidate", envelope(type, { path: "a.js", text: "x" }))).toMatchObject({ ok: false, code: "reserved_type", id: "m1" });
    }
    for (const type of ["exec", "command.run", "file.write", "shell", "question.drop", "admit", "feed"]) {
      expect(parseRoomMessage("toCandidate", envelope(type, {}))).toMatchObject({ ok: false, code: "unknown_type" });
    }
  });

  it("refuses broken JSON, a wrong version and oversized frames", () => {
    expect(parseRoomMessage("toCandidate", "{")).toMatchObject({ ok: false, code: "bad_message" });
    expect(parseRoomMessage("toCandidate", JSON.stringify({ v: 2, type: "ping", id: "a", body: {} }))).toMatchObject({ ok: false, code: "bad_message" });
    const big = envelope("question", { messageId: "q", from, text: "x".repeat(ROOM_LIMITS.toCandidateBytes), sentAt: "2026-11-02T09:00:00.000Z" });
    expect(parseRoomMessage("toCandidate", big)).toMatchObject({ ok: false, code: "too_large" });
  });

  it("accepts a snippet as text only, within the snippet limit", () => {
    const body = { messageId: "s1", from, text: "const x = 1;\n", language: "ts", sentAt: "2026-11-02T09:00:00.000Z" };
    const parsed = parseRoomMessage("toCandidate", envelope("snippet", body));
    expect(parsed.ok).toBe(true);
    const tooLong = { ...body, text: "x".repeat(ROOM_LIMITS.snippetChars + 1) };
    expect(parseRoomMessage("toCandidate", envelope("snippet", tooLong))).toMatchObject({ ok: false, code: "bad_message" });
  });

  it("only accepts file requests for workspace-relative paths", () => {
    const ok = ["src/a.js", "README.md", "a/b/c.txt", ".env"];
    const bad = ["/etc/passwd", "../x", "a/../../x", "C:/x", "c:x", "a\\b", "./a", "a//b", ".git/config", "a/.git/HEAD", ""];
    for (const path of ok) expect(WorkspacePath.safeParse(path).success, path).toBe(true);
    for (const path of bad) expect(WorkspacePath.safeParse(path).success, path).toBe(false);
  });
});

describe("other directions", () => {
  it("lets observers send nothing but hello and pong", () => {
    expect(STAFF_OUTBOUND_TYPES.filter((type) => !INTERVIEWER_ONLY_TYPES.includes(type))).toEqual(["hello", "pong"]);
  });

  it("parses a candidate events batch and refuses one over the batch limit", () => {
    const event = {
      v: 1,
      session: "s",
      seq: 0,
      ts: "2026-11-02T09:00:00.000Z",
      source: "system",
      type: "session.start",
      provider: null,
      data: {},
      prev: null,
      hash: "a".repeat(64),
    };
    expect(parseRoomMessage("fromCandidate", envelope("events", { events: [event] })).ok).toBe(true);
    const many = Array.from({ length: ROOM_LIMITS.batch + 1 }, (_, seq) => ({ ...event, seq }));
    expect(parseRoomMessage("fromCandidate", envelope("events", { events: many }))).toMatchObject({ ok: false, code: "bad_message" });
    expect(CANDIDATE_OUTBOUND_TYPES).toContain("digests");
  });

  it("does not carry interviewer notes anywhere", () => {
    const all = [...CANDIDATE_INBOUND_TYPES, ...CANDIDATE_OUTBOUND_TYPES, ...STAFF_OUTBOUND_TYPES];
    expect(all.some((type) => type.includes("note"))).toBe(false);
  });
});

describe("join codes", () => {
  it("generates canonical codes from the whole alphabet", () => {
    const seen = new Set<string>();
    for (let index = 0; index < 400; index += 1) {
      const code = generateJoinCode();
      expect(isCanonicalJoinCode(code)).toBe(true);
      expect(normalizeJoinCode(code)).toEqual({ ok: true, code });
      for (const char of code.slice(4).replace("-", "")) seen.add(char);
    }
    expect(seen.size).toBe(JOIN_CODE_ALPHABET.length);
  });

  it("forgives what people type and refuses what cannot be a code", () => {
    expect(normalizeJoinCode("flg-7k2-qxm")).toEqual({ ok: true, code: "FLG-7K2-QXM" });
    expect(normalizeJoinCode("7k2qxm")).toEqual({ ok: true, code: "FLG-7K2-QXM" });
    expect(normalizeJoinCode("FLG-OIL-UUU")).toEqual({ ok: true, code: "FLG-011-VVV" });
    expect(normalizeJoinCode("FLG-7K2-QX")).toEqual({ ok: false, reason: "length" });
    expect(normalizeJoinCode("ABC-7K2-QXM")).toEqual({ ok: false, reason: "prefix" });
    expect(normalizeJoinCode("FLG-7K2-QX#")).toEqual({ ok: false, reason: "character" });
  });
});
