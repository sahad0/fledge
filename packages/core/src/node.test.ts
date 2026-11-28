import { describe, expect, it } from "vitest";

import { canonicalJson } from "./canonicalJson.ts";
import type { FledgeEvent, UnhashedEvent } from "./events.ts";
import { findChainBreak, hashEvent } from "./node.ts";

function chain(count: number): FledgeEvent[] {
  const events: FledgeEvent[] = [];
  for (let seq = 0; seq < count; seq += 1) {
    const unhashed: UnhashedEvent = {
      v: 1,
      session: "s1",
      seq,
      ts: new Date(Date.UTC(2026, 10, 28, 9, 0, seq)).toISOString(),
      source: "agent",
      type: "tool.call",
      provider: "claude",
      data: { itemId: `t${seq}`, tool: "Read", kind: "other", input: { b: 2, a: 1 } },
      prev: events.at(-1)?.hash ?? null,
    };
    events.push({ ...unhashed, hash: hashEvent(unhashed) });
  }
  return events;
}

describe("canonicalJson", () => {
  it("sorts keys at every depth and drops undefined members", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: undefined }], c: null } })).toBe(
      '{"a":{"c":null,"d":[3,{"z":1}]},"b":1}',
    );
  });
});

describe("hash chain", () => {
  it("hashes independently of key order", () => {
    const [event] = chain(1);
    const reordered = { ...event!, data: { input: { a: 1, b: 2 }, kind: "other", tool: "Read", itemId: "t0" } };
    expect(hashEvent(reordered)).toBe(event!.hash);
  });

  it("holds for an untouched chain and finds the first tampered event", () => {
    const events = chain(4);
    expect(findChainBreak(events)).toBeNull();
    const tampered = events.map((event) =>
      event.seq === 2 ? { ...event, data: { ...event.data, tool: "Write" } } : event,
    );
    expect(findChainBreak(tampered)).toBe(2);
    expect(findChainBreak(events.filter((event) => event.seq !== 1))).toBe(2);
  });
});
