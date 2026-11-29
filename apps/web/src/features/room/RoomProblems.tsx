import type { RoomView } from "@fledge/core";

import { cx } from "../../lib/cx.ts";
import { formatTimeOfDay } from "../../lib/feed.ts";
import { connectionText } from "../../lib/room.ts";

/** The connection line and the last error, shown in every phase without blocking anything. */
/** `since`: leave out an error older than this, such as one from before the room ended. */
export function RoomProblems({
  view,
  now,
  tone = "dark",
  className,
  since,
}: {
  view: RoomView;
  now: number;
  tone?: "dark" | "paper";
  className?: string;
  since?: string | undefined;
}) {
  const connection = connectionText(view, now);
  const error = view.lastError !== null && (since === undefined || view.lastError.at >= since) ? view.lastError : null;
  if (connection === null && error === null) return null;
  const quiet = tone === "dark" ? "text-fg-2" : "text-ink-2";
  return (
    <div className={cx("flex flex-col gap-1 text-[12.5px] leading-5", className)}>
      {connection !== null && (
        <p role="status" className={cx("m-0 border-l-2 pl-3", connection.tone === "warn" ? (tone === "dark" ? "border-warn text-fg" : "border-concern text-ink") : cx("border-line-2", quiet))}>
          {connection.text}
        </p>
      )}
      {error !== null && (
        <p className={cx("m-0 border-l-2 pl-3", tone === "dark" ? "border-line-2" : "border-rule", quiet)}>
          <span className="font-mono text-[11.5px]">{formatTimeOfDay(error.at)}</span> {error.message}
        </p>
      )}
    </div>
  );
}
