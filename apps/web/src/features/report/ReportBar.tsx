import type { Report } from "@fledge/core";
import { ChevronLeft } from "lucide-react";
import { Link } from "react-router";

import { Button } from "../../components/ui/Button.tsx";
import { TopBar } from "../../components/ui/TopBar.tsx";
import { baseName } from "../../lib/format.ts";

export function ReportBar({ report, onExport }: { report: Report | null; onExport: () => void }) {
  const session = report?.session;
  return (
    <TopBar
      title={
        <>
          <Link to="/" className="flex items-center gap-1 text-fg-2 no-underline hover:text-fg">
            <ChevronLeft size={12} strokeWidth={1.5} aria-hidden="true" />
            Sessions
          </Link>
          {session && (
            <>
              <span aria-hidden="true" className="h-4 w-px bg-line" />
              <span className="truncate font-medium">{session.taskTitle ?? session.title}</span>
              <span className="truncate font-mono text-[12px] text-fg-3">{baseName(session.workspaceRoot)}</span>
              {session.status === "recording" && (
                <Link to={`/sessions/${encodeURIComponent(session.id)}`} className="text-fg-2 underline hover:text-fg">
                  Still recording, back to the workspace
                </Link>
              )}
            </>
          )}
        </>
      }
    >
      <Button onClick={() => window.print()} disabled={report === null}>
        Print
      </Button>
      <Button onClick={onExport} disabled={report === null}>
        Export
      </Button>
    </TopBar>
  );
}
