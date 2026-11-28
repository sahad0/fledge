import type { ToolUse } from "@fledge/core";

import { Card, CardHeader } from "../../components/ui/Card.tsx";
import { formatShare } from "../../lib/format.ts";

/** Share of counted actions per kind, as plain bars: one colour, so nothing needs a legend. */
export function ActivityMix({ toolUse }: { toolUse: ReadonlyArray<ToolUse> }) {
  const rows = [...toolUse].sort((a, b) => b.share - a.share);
  return (
    <Card aria-labelledby="mix-heading">
      <CardHeader id="mix-heading" title="Activity mix" />
      {rows.length === 0 ? (
        <p className="m-0 px-4 py-3 text-[13px] text-muted">No actions were recorded.</p>
      ) : (
        <ul className="m-0 grid list-none gap-2 px-4 py-3">
          {rows.map((row) => (
            <li key={row.label} className="grid grid-cols-[120px_1fr_40px] items-center gap-2.5 text-[13px]">
              <span className="truncate">{row.label}</span>
              <span className="h-1.5 overflow-hidden rounded-[3px] bg-line" aria-hidden="true">
                <span className="block h-full rounded-[3px] bg-ink/70" style={{ width: `${Math.round(row.share * 100)}%` }} />
              </span>
              <span className="text-right text-[12.5px] text-muted tabular-nums">{formatShare(row.share)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
