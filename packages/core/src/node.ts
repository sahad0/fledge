// Node-only helpers. Kept off the main entry so the browser bundle never pulls in node:crypto.
import { createHash } from "node:crypto";

import { canonicalJson } from "./canonicalJson.ts";
import type { FledgeEvent, UnhashedEvent } from "./events.ts";

/** sha256 hex of the canonical JSON of the event without its `hash` field. */
export const hashEvent = (event: UnhashedEvent): string => {
  const { v, session, seq, ts, source, type, provider, data, prev } = event;
  return createHash("sha256")
    .update(canonicalJson({ v, session, seq, ts, source, type, provider, data, prev }))
    .digest("hex");
};

/** The first event, in seq order, whose seq, `prev` or `hash` breaks the chain; null when it holds. */
export const findChainBreak = (events: ReadonlyArray<FledgeEvent>): number | null => {
  let prev: string | null = null;
  for (const [index, event] of events.entries()) {
    if (event.seq !== index || event.prev !== prev || event.hash !== hashEvent(event)) {
      return event.seq;
    }
    prev = event.hash;
  }
  return null;
};

export const sha256Hex = (input: string | Uint8Array): string =>
  createHash("sha256").update(input).digest("hex");
