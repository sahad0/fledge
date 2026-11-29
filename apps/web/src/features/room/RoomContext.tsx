import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { RoomStreamMessage, RoomView } from "@fledge/core";

import type { FledgeClient } from "../../api/client.ts";
import { useClient } from "../../api/context.tsx";
import { useReconnectingSocket, type SocketStatus } from "../../hooks/useReconnectingSocket.ts";

export interface RoomContextValue {
  /** The latest room view; null until the server first answers. */
  readonly view: RoomView | null;
  /** The local socket to this Fledge server (not the rooms service). */
  readonly socket: SocketStatus;
  /** Runs a room call and keeps the view it answers. Errors are thrown to the caller. */
  readonly act: (call: (client: FledgeClient) => Promise<RoomView>) => Promise<RoomView>;
}

const RoomContext = createContext<RoomContextValue | null>(null);

/** Keeps the newer of two views: the socket and a call's answer can arrive in either order. */
export function newerView(current: RoomView | null, next: RoomView): RoomView {
  return current === null || next.updatedAt >= current.updatedAt ? next : current;
}

/** Follows /ws/room for the whole app, so every screen sees the same room. */
export function RoomProvider({ children }: { children: ReactNode }) {
  const client = useClient();
  const [view, setView] = useState<RoomView | null>(null);
  const { status } = useReconnectingSocket(
    "room",
    () => client.roomSocket(),
    (raw) => {
      let message: RoomStreamMessage;
      try {
        message = JSON.parse(raw) as RoomStreamMessage;
      } catch {
        return;
      }
      if (message.type === "room") setView((current) => newerView(current, message.room));
    },
  );
  const act = useCallback(
    async (call: (client: FledgeClient) => Promise<RoomView>) => {
      const next = await call(client);
      setView((current) => newerView(current, next));
      return next;
    },
    [client],
  );
  const value = useMemo(() => ({ view, socket: status, act }), [view, status, act]);
  return <RoomContext value={value}>{children}</RoomContext>;
}

export function useRoom(): RoomContextValue {
  const value = useContext(RoomContext);
  if (value === null) throw new Error("useRoom needs a RoomProvider.");
  return value;
}

/** For tests and previews: a fixed room. */
export function StaticRoomProvider({ view, act, children }: { view: RoomView | null; act?: RoomContextValue["act"]; children: ReactNode }) {
  const value = useMemo<RoomContextValue>(
    () => ({ view, socket: "open", act: act ?? (() => Promise.reject(new Error("No room in this preview."))) }),
    [view, act],
  );
  return <RoomContext value={value}>{children}</RoomContext>;
}
