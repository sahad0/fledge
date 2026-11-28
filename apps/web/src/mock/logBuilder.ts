import type { EventData, EventSource, EventType, FledgeEvent } from "@fledge/core";

/** Not a real hash: mock mode only needs stable, chain-shaped strings. */
function fakeHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + code, 0x5bd1e995) >>> 0;
  }
  return (h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")).repeat(4);
}

/** Appends events with seq, ts, prev and hash filled in, at offsets from a start time. */
export class LogBuilder {
  readonly events: FledgeEvent[] = [];
  readonly #session: string;
  readonly #startMs: number;

  constructor(session: string, startMs: number) {
    this.#session = session;
    this.#startMs = startMs;
  }

  /** `at` is seconds after the start; omit it to append "now". */
  push(type: EventType, source: EventSource, provider: string | null, data: EventData, at?: number): FledgeEvent {
    const previous = this.events.at(-1) ?? null;
    const seq = this.events.length;
    const ts = new Date(at === undefined ? Date.now() : this.#startMs + at * 1000).toISOString();
    const base = { v: 1 as const, session: this.#session, seq, ts, source, type, provider, data, prev: previous?.hash ?? null };
    const event: FledgeEvent = { ...base, hash: fakeHash(JSON.stringify(base)) };
    this.events.push(event);
    return event;
  }
}
