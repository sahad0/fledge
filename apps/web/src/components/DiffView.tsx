import { useMemo, useState } from "react";

import { cx } from "../lib/cx.ts";
import { parseUnifiedDiff, type DiffLine } from "../lib/diff.ts";
import { Button } from "./ui/Button.tsx";

const LIMIT = 400;

const ROW: Record<DiffLine["kind"], string> = {
  add: "bg-accent-soft",
  del: "bg-fail-soft",
  context: "",
  hunk: "bg-paper text-muted",
  note: "text-muted italic",
};

const SIGN: Record<DiffLine["kind"], string> = { add: "+", del: "−", context: " ", hunk: "", note: "" };

/** A unified diff with old and new line numbers. Long diffs show the first 400 lines until asked. */
export function DiffView({ diff, className }: { diff: string; className?: string }) {
  const lines = useMemo(() => parseUnifiedDiff(diff), [diff]);
  const [all, setAll] = useState(false);
  const shown = all ? lines : lines.slice(0, LIMIT);

  if (lines.length === 0) return <p className="m-0 px-4 py-3 text-[13px] text-muted">No line changes.</p>;

  return (
    <div className={cx("overflow-x-auto font-mono text-[12.5px] leading-[1.6]", className)}>
      <table className="w-full border-collapse">
        <tbody>
          {shown.map((line, index) => (
            <tr key={index} className={ROW[line.kind]}>
              {line.kind === "hunk" || line.kind === "note" ? (
                <td colSpan={4} className="px-3 py-0.5 whitespace-pre">
                  {line.text}
                </td>
              ) : (
                <>
                  <td className="w-[1%] min-w-[40px] pr-2 pl-3 text-right text-[11.5px] text-muted select-none">{line.oldNo ?? ""}</td>
                  <td className="w-[1%] min-w-[40px] pr-2 text-right text-[11.5px] text-muted select-none">{line.newNo ?? ""}</td>
                  <td
                    className={cx("w-[1%] pr-1.5 select-none", line.kind === "add" ? "text-accent-ink" : line.kind === "del" ? "text-fail-ink" : "")}
                    aria-label={line.kind === "add" ? "added" : line.kind === "del" ? "removed" : undefined}
                  >
                    {SIGN[line.kind]}
                  </td>
                  <td className="pr-4 whitespace-pre">{line.text}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {!all && lines.length > LIMIT && (
        <div className="px-3 py-2">
          <Button size="sm" onClick={() => setAll(true)}>
            Show all {lines.length} lines
          </Button>
        </div>
      )}
    </div>
  );
}
