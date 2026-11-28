import type { SessionSummary } from "@fledge/core";
import { ChevronLeft } from "lucide-react";
import { Link } from "react-router";

import { Button } from "../../components/ui/Button.tsx";
import { TopBar } from "../../components/ui/TopBar.tsx";
import { baseName } from "../../lib/format.ts";

/**
 * The report's top bar. A report from this machine offers Print and Export; one opened from a
 * file says so, names the file and offers Print only.
 */
export function ReportBar({
  session,
  fileName,
  onExport,
  exporting = false,
}: {
  session: SessionSummary | null;
  /** Set when the report was opened from a shared file. */
  fileName?: string;
  onExport?: () => void;
  exporting?: boolean;
}) {
  return (
    <TopBar
      title={
        <>
          <Link to="/" className="flex items-center gap-1 text-fg-2 no-underline hover:text-fg">
            <ChevronLeft size={12} strokeWidth={1.5} aria-hidden="true" />
            Sessions
          </Link>
          {fileName !== undefined && (
            <>
              <span aria-hidden="true" className="h-4 w-px bg-line" />
              <span className="shrink-0 text-fg-2">Opened from a file</span>
              <span className="truncate font-mono text-[12px] text-fg-3" title={fileName}>
                {fileName}
              </span>
            </>
          )}
          {session && (
            <>
              <span aria-hidden="true" className="h-4 w-px bg-line" />
              <span className="truncate font-medium">{session.taskTitle ?? session.title}</span>
              {fileName === undefined && <span className="truncate font-mono text-[12px] text-fg-3">{baseName(session.workspaceRoot)}</span>}
              {fileName === undefined && session.status === "recording" && (
                <Link to={`/sessions/${encodeURIComponent(session.id)}`} className="text-fg-2 underline hover:text-fg">
                  Still recording, back to the workspace
                </Link>
              )}
            </>
          )}
        </>
      }
    >
      <Button onClick={() => window.print()} disabled={session === null}>
        Print
      </Button>
      {onExport && (
        <Button onClick={onExport} disabled={session === null || exporting}>
          {exporting ? "Exporting…" : "Export"}
        </Button>
      )}
    </TopBar>
  );
}
