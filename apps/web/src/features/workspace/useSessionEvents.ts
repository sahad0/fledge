import { useRef, useState } from "react";
import type { EventStreamMessage, FledgeEvent, SessionDetail } from "@fledge/core";

import { useClient } from "../../api/context.tsx";
import { useReconnectingSocket } from "../../hooks/useReconnectingSocket.ts";

/** Replayed on connect so the attribution strip knows recent edits after a page reload. */
const BACKLOG = 200;

export interface LastEdit {
  readonly actor: "agent" | "human";
  readonly provider: string | null;
  readonly ts: string;
  readonly diff: string | null;
}

/**
 * Follows the session's event stream: the live event count, the latest edit per file, and a
 * callback for each new event. Reconnects resume after the last seen seq.
 */
export function useSessionEvents(session: SessionDetail, onEvent: (event: FledgeEvent, live: boolean) => void) {
  const client = useClient();
  const [lastSeq, setLastSeq] = useState<number | null>(session.lastSeq);
  const [edits, setEdits] = useState<ReadonlyMap<string, LastEdit>>(new Map());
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
      if (event.type === "file.edit" && typeof event.data.path === "string") {
        const path = event.data.path.replaceAll("\\", "/");
        const edit: LastEdit = {
          actor: event.data.actor === "human" ? "human" : "agent",
          provider: event.provider,
          ts: event.ts,
          diff: typeof event.data.diff === "string" ? event.data.diff : null,
        };
        setEdits((previous) => new Map(previous).set(path, edit));
      }
      onEventRef.current(event, event.seq > liveAfter.current);
    },
  );

  const count = Math.max(session.eventCount, lastSeq === null ? 0 : lastSeq + 1);
  return { count, status, edits };
}
