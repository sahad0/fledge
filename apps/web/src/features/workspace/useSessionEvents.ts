import { useRef, useState } from "react";
import type { EventStreamMessage, FledgeEvent, SessionDetail } from "@fledge/core";

import { useClient } from "../../api/context.tsx";
import { useReconnectingSocket } from "../../hooks/useReconnectingSocket.ts";

/** Replayed on connect so the feed and agent states are right after a page reload. */
const BACKLOG = 200;
/** Recent events kept in memory; the feed shows five and agent states only need the latest turn. */
const KEEP = 500;

/**
 * Follows the session's event stream: the live event count, the recent events, and a callback
 * for each new one. Reconnects resume after the last seen seq.
 */
export function useSessionEvents(session: SessionDetail, onEvent: (event: FledgeEvent, live: boolean) => void) {
  const client = useClient();
  const [lastSeq, setLastSeq] = useState<number | null>(session.lastSeq);
  const [recent, setRecent] = useState<ReadonlyArray<FledgeEvent>>([]);
  const cursor = useRef(Math.max(-1, (session.lastSeq ?? -1) - BACKLOG));
  const liveAfter = useRef(session.lastSeq ?? -1);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  const { status } = useReconnectingSocket(
    session.id,
    () => client.eventSocket(session.id, cursor.current),
    (raw) => {
      let message: EventStreamMessage;
      try {
        message = JSON.parse(raw) as EventStreamMessage;
      } catch {
        return;
      }
      if (message.type === "ready") {
        if (message.lastSeq !== null) setLastSeq((seq) => Math.max(seq ?? -1, message.lastSeq ?? -1));
        return;
      }
      const event = message.event;
      if (event.seq <= cursor.current) return;
      cursor.current = event.seq;
      setLastSeq((seq) => Math.max(seq ?? -1, event.seq));
      setRecent((list) => (list.length >= KEEP ? [...list.slice(list.length - KEEP + 1), event] : [...list, event]));
      onEventRef.current(event, event.seq > liveAfter.current);
    },
  );

  const count = Math.max(session.eventCount, lastSeq === null ? 0 : lastSeq + 1);
  const lastTest = recent.findLast((event) => event.type === "test.run") ?? null;
  return { count, status, recent, lastTest };
}
