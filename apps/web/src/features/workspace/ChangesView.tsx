import { useState } from "react";
import type { ChangesResponse, FileChange } from "@fledge/core";
import { ChevronDown, ChevronRight } from "lucide-react";

import { DiffView } from "../../components/DiffView.tsx";
import { Tag } from "../../components/ui/Pill.tsx";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/States.tsx";
import type { AsyncState } from "../../hooks/useAsync.ts";
import { useNow } from "../../hooks/useNow.ts";
import { agentName } from "../../lib/agents.ts";
import { formatStats } from "../../lib/diff.ts";
import { formatRelative } from "../../lib/format.ts";

const STATUS_TAG = {
  added: { tone: "accent", label: "new" },
  modified: { tone: "warn", label: "changed" },
  deleted: { tone: "fail", label: "deleted" },
} as const;

export function changedByText(change: FileChange, provider: string | null): string {
  const agent = change.changedBy.includes("agent");
  const human = change.changedBy.includes("human");
  if (agent && human) return `Changed by ${agentName(provider)} and you`;
  if (agent) return `Changed by ${agentName(provider)}`;
  if (human) return "Changed by you";
  return "No edit on record for this file";
}

/** Every file that differs from the session start, with its diff and who changed it. */
export function ChangesView({
  changes,
  provider,
  onRetry,
  onOpenFile,
}: {
  changes: AsyncState<ChangesResponse>;
  provider: string | null;
  onRetry: () => void;
  onOpenFile: (path: string) => void;
}) {
  if (changes.data === null) {
    return changes.status === "error" ? (
      <ErrorState error={changes.error} title="Could not load the changes" onRetry={onRetry} />
    ) : (
      <LoadingState label="Loading changes" lines={5} />
    );
  }
  const files = changes.data.files;
  if (files.length === 0) {
    return (
      <EmptyState title="No changes yet" className="h-full">
        Files you or an agent change in this workspace appear here, each with its diff.
      </EmptyState>
    );
  }
  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-3">
      {files.map((change) => (
        <ChangeItem key={change.path} change={change} provider={provider} defaultOpen={files.length <= 4} onOpenFile={onOpenFile} />
      ))}
    </ul>
  );
}

function ChangeItem({ change, provider, defaultOpen, onOpenFile }: { change: FileChange; provider: string | null; defaultOpen: boolean; onOpenFile: (path: string) => void }) {
  const [open, setOpen] = useState(defaultOpen);
  const now = useNow(30_000);
  const tag = STATUS_TAG[change.status];
  const stats = formatStats(change.additions, change.deletions);
  const bodyId = `change-${change.path.replace(/[^a-zA-Z0-9]/g, "-")}`;
  return (
    <li className="overflow-hidden rounded-[10px] border border-line">
      <div className="flex items-center gap-2 bg-paper/70 px-2 py-1.5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-0.5 text-left"
        >
          {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          <span className="truncate font-mono text-[13px] font-semibold">{change.path}</span>
          <Tag tone={tag.tone}>{tag.label}</Tag>
          {stats && <span className="shrink-0 font-mono text-[12px] text-muted">{stats}</span>}
        </button>
        <span className="hidden shrink-0 text-[12px] text-muted xl:inline">
          {changedByText(change, provider)}
          {change.lastChangedAt && `, ${formatRelative(change.lastChangedAt, now)}`}
        </span>
        {change.status !== "deleted" && !change.binary && (
          <button type="button" onClick={() => onOpenFile(change.path)} className="shrink-0 rounded-md px-1.5 py-0.5 text-[12.5px] font-semibold text-accent-ink hover:underline">
            Open
          </button>
        )}
      </div>
      {open && (
        <div id={bodyId} className="border-t border-line">
          <p className="m-0 px-3 py-1.5 text-[12px] text-muted xl:hidden">{changedByText(change, provider)}</p>
          {change.binary ? (
            <p className="m-0 px-3 py-2.5 text-[13px] text-muted">Binary file, no diff to show.</p>
          ) : change.diff === null ? (
            <p className="m-0 px-3 py-2.5 text-[13px] text-muted">This diff is too large to show.</p>
          ) : (
            <DiffView diff={change.diff} />
          )}
        </div>
      )}
    </li>
  );
}
