import { lazy, Suspense } from "react";
import type { FileChange } from "@fledge/core";

import { Button } from "../../components/ui/Button.tsx";
import { EmptyState, LoadingState } from "../../components/ui/States.tsx";
import { changedLines } from "../../lib/diff.ts";
import { AuthorLegend } from "./AuthorMark.tsx";
import { isDirty, type OpenFile } from "./useOpenFiles.ts";

const CodeEditor = lazy(() => import("./CodeEditor.tsx").then((module) => ({ default: module.CodeEditor })));

/** One open file: a path row with save state and the authorship legend, any notices, the editor. */
export function FilePane({
  file,
  change,
  labelId,
  onChange,
  onSave,
  onReload,
  onKeepMine,
}: {
  file: OpenFile;
  change: FileChange | undefined;
  labelId: string;
  onChange: (content: string) => void;
  onSave: () => void;
  onReload: () => void;
  onKeepMine: () => void;
}) {
  const dirty = isDirty(file);
  const parts = file.path.split("/");
  const saveState = file.saving ? "Saving…" : file.saveError ? "Not saved" : dirty ? "Unsaved" : "";
  // The contract gives authorship per file (`lastChangedBy`), not per line, so every line the diff
  // marks as changed takes the colour of whoever changed the file last.
  const lines = change?.diff ? changedLines(change.diff) : [];
  const author = change?.lastChangedBy ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-7 shrink-0 items-center gap-4 border-b border-line px-4 font-mono text-[12px] text-fg-3">
        <span id={labelId} className="min-w-0 flex-1 truncate">
          {parts.slice(0, -1).map((part) => `${part} / `)}
          <span className="text-fg-2">{parts.at(-1)}</span>
        </span>
        <span aria-live="polite" className={file.saveError ? "text-fail" : "text-fg-2"}>
          {saveState}
        </span>
        {dirty && (
          <Button variant="ghost" className="h-5 px-1 font-sans text-[12px]" onClick={onSave} disabled={file.saving} shortcut="Ctrl S" aria-keyshortcuts="Control+S">
            Save
          </Button>
        )}
        <AuthorLegend />
      </div>
      {file.saveError && (
        <p role="alert" className="m-0 shrink-0 border-b border-line border-l-2 border-l-fail px-4 py-1 text-fg">
          Could not save: {file.saveError}
        </p>
      )}
      {file.diskChanged && (
        <div role="alert" className="flex shrink-0 items-center gap-3 border-b border-line border-l-2 border-l-warn px-4 py-1">
          <span className="flex-1 text-fg">This file changed on disk while you had unsaved edits.</span>
          <Button onClick={onReload}>Load the new version</Button>
          <Button variant="ghost" onClick={onKeepMine}>
            Keep mine
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1">
        {file.status === "loading" && <LoadingState label={`Opening ${file.path}`} lines={8} />}
        {file.status === "error" && (
          <EmptyState title="This file cannot be opened here" className="h-full">
            {file.error}
          </EmptyState>
        )}
        {file.status === "ready" && (
          <Suspense fallback={<LoadingState label="Loading the editor" lines={8} />}>
            <CodeEditor path={file.path} value={file.content} onChange={onChange} labelledBy={labelId} changedLines={lines} author={author} />
          </Suspense>
        )}
      </div>
    </div>
  );
}
