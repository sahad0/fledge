import type { FledgeEvent } from "@fledge/core";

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

/**
 * The 24px monospace strip at the bottom. The contract has no branch name (only the start SHA),
 * so the branch is left out.
 */
export function StatusBar({ count, lastTest, unsaved }: { count: number; lastTest: FledgeEvent | null; unsaved: number }) {
  return (
    <footer className="flex h-6 shrink-0 items-center gap-6 overflow-hidden border-t border-line bg-panel px-4 font-mono text-[11.5px] whitespace-nowrap text-fg-2">
      <span>{plural(count, "event")} recorded</span>
      <LastTest event={lastTest} />
      <span>local only</span>
      <span className="flex-1" />
      {unsaved > 0 && <span>{plural(unsaved, "unsaved file")}</span>}
    </footer>
  );
}
