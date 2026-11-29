import type { FledgeEvent } from "@fledge/core";
import { GitBranch } from "lucide-react";

import { plural } from "../../lib/format.ts";

function LastTest({ event }: { event: FledgeEvent | null }) {
  if (event === null) return <span>tests not run yet</span>;
  const passed = typeof event.data.passed === "number" ? event.data.passed : null;
  const failed = typeof event.data.failed === "number" ? event.data.failed : null;
  if (passed === null && failed === null) {
    return <span>tests {event.data.ok === true ? <span className="text-pass">passed</span> : <span className="text-fail">failed</span>}</span>;
  }
  return (
    <span>
      tests <span className={passed ? "text-pass" : undefined}>{passed ?? 0} passed</span>,{" "}
      <span className={failed ? "text-fail" : undefined}>{failed ?? 0} failed</span>
    </span>
  );
}

/** The 24px monospace strip at the bottom. The branch is the one checked out when the session started. */
export function StatusBar({
  count,
  lastTest,
  unsaved,
  branch,
  sharing = "local",
}: {
  count: number;
  lastTest: FledgeEvent | null;
  unsaved: number;
  branch: string | null;
  /** Where the log goes: this machine only, or a live interview room. */
  sharing?: "local" | "live" | "paused";
}) {
  return (
    <footer className="flex h-6 shrink-0 items-center gap-6 overflow-hidden border-t border-line bg-panel px-4 font-mono text-[11.5px] whitespace-nowrap text-fg-2">
      {branch && (
        <span className="flex min-w-0 items-center gap-1.5" title="Branch when the session started">
          <GitBranch size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
          <span className="sr-only">Branch </span>
          <span className="truncate">{branch}</span>
        </span>
      )}
      <span>{plural(count, "event")} recorded</span>
      <LastTest event={lastTest} />
      <span>{sharing === "local" ? "local only" : sharing === "live" ? "shared live" : "sharing paused"}</span>
      <span className="flex-1" />
      {unsaved > 0 && <span>{plural(unsaved, "unsaved file")}</span>}
    </footer>
  );
}
