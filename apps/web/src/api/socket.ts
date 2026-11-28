export interface SocketHandlers {
  onOpen(): void;
  onMessage(data: string): void;
  onClose(code: number): void;
}

export interface SocketConnection {
  send(data: string): void;
  close(): void;
}

/** Opens one connection. Reconnecting calls it again, so it must start fresh each time. */
export type SocketOpener = (handlers: SocketHandlers) => SocketConnection;

export function browserSocket(path: string, protocols: string[]): SocketOpener {
  return (handlers) => {
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${scheme}://${window.location.host}${path}`, protocols);
    socket.onopen = () => handlers.onOpen();
    socket.onmessage = (event) => {
      if (typeof event.data === "string") handlers.onMessage(event.data);
    };
    socket.onclose = (event) => handlers.onClose(event.code);
    return {
      send: (data) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(data);
      },
      close: () => {
        socket.onclose = null;
        socket.close();
      },
    };
  };
}
