import { useCallback, useEffect, useRef, useState } from "react";

import type { SocketConnection, SocketOpener } from "../api/socket.ts";
import { backoffDelay } from "../lib/backoff.ts";

export type SocketStatus = "connecting" | "open" | "reconnecting" | "closed";

/** Close codes after which retrying cannot help (see WS_CLOSE in the contract). */
const FINAL_CODES = new Set([4400, 4404]);

/**
 * Keeps a WebSocket open, reconnecting with backoff when it drops. `open` is called for every
 * attempt, so it can read the latest cursor (for example `afterSeq`). A new `key` starts a new
 * connection; a null key keeps the socket closed.
 */
export function useReconnectingSocket(
  key: string | null,
  open: () => SocketOpener,
  onMessage: (data: string) => void,
): { status: SocketStatus; send: (data: string) => void } {
  const [status, setStatus] = useState<SocketStatus>(key === null ? "closed" : "connecting");
  const connection = useRef<SocketConnection | null>(null);
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    if (key === null) {
      setStatus("closed");
      return;
    }
    let disposed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      if (disposed) return;
      connection.current = openRef.current()({
        onOpen: () => {
          attempt = 0;
          if (!disposed) setStatus("open");
        },
        onMessage: (data) => {
          if (!disposed) onMessageRef.current(data);
        },
        onClose: (code) => {
          connection.current = null;
          if (disposed) return;
          if (FINAL_CODES.has(code)) {
            setStatus("closed");
            return;
          }
          setStatus("reconnecting");
          timer = setTimeout(connect, backoffDelay(attempt));
          attempt += 1;
        },
      });
    };

    setStatus("connecting");
    connect();
    return () => {
      disposed = true;
      clearTimeout(timer);
      connection.current?.close();
      connection.current = null;
    };
  }, [key]);

  const send = useCallback((data: string) => connection.current?.send(data), []);
  return { status, send };
}
