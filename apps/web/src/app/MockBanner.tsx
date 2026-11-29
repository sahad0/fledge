import type { RoomEndView } from "@fledge/core";

import type { FledgeClient } from "../api/client.ts";
import { useRoom } from "../features/room/RoomContext.tsx";
import type { MockRoom } from "../mock/mockRoom.ts";

const ENDINGS: ReadonlyArray<RoomEndView["reason"]> = ["interviewer_ended", "expired", "service_ended", "stopped", "lost"];

/** Mock mode only: make the scripted room do what only the other side can do. */
function RoomControls({ room }: { room: MockRoom }) {
  const { view } = useRoom();
  if (view === null || view.phase === "idle" || view.phase === "ended") return null;
  const control = "underline hover:text-fg";
  return (
    <span className="flex items-center gap-2 text-fg-3">
      <span>room:</span>
      <button type="button" className={control} onClick={() => room.dropConnection()}>
        drop connection
      </button>
      {(view.phase === "live" || view.phase === "paused") && (
        <button type="button" className={control} onClick={() => room.addColleague()}>
          someone joins
        </button>
      )}
      <span>end:</span>
      {ENDINGS.map((reason) => (
        <button key={reason} type="button" className={control} onClick={() => room.endFromRoom(reason)}>
          {reason}
        </button>
      ))}
    </span>
  );
}

/** A thin strip so nobody mistakes the sample data for a real session. */
export function MockBanner({ client }: { client?: FledgeClient }) {
  const room = client !== undefined && "mockRoom" in client ? (client.mockRoom as MockRoom) : null;
  return (
    <div className="no-print flex h-5 shrink-0 items-center justify-center gap-6 overflow-hidden border-b border-line bg-base font-mono text-[11px] whitespace-nowrap text-warn">
      <span>mock mode: sample data, not connected to a Fledge server</span>
      {room !== null && <RoomControls room={room} />}
    </div>
  );
}
