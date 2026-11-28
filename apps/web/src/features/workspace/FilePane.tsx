import { lazy, Suspense } from "react";
import { Save } from "lucide-react";

import { Button } from "../../components/ui/Button.tsx";
import { EmptyState, LoadingState } from "../../components/ui/States.tsx";
import { isDirty, type OpenFile } from "./useOpenFiles.ts";

const CodeEditor = lazy(() => import("./CodeEditor.tsx").then((module) => ({ default: module.CodeEditor })));

/** One open file: a path bar with save state, any disk-change notice, then the editor. */
export function FilePane({
  file,
  labelId,
  onChange,
  onSave,
  onReload,
  onKeepMine,
}: {
  file: OpenFile;
  labelId: string;
  onChange: (content: string) => void;
  onSave: () => void;
  onReload: () => void;
  onKeepMine: () => void;
}) {
  const dirty = isDirty(file);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3 text-[12.5px]">
        <span id={labelId} className="min-w-0 flex-1 truncate font-mono text-muted">
          {file.path}
        </span>
        <span aria-live="polite" className="shrink-0 text-muted">
          {file.saving ? "Saving…" : file.saveError ? "" : dirty ? "Unsaved changes" : file.status === "ready" ? "Saved" : ""}
        </span>
        <Button size="sm" icon={<Save size={13} aria-hidden="true" />} onClick={onSave} disabled={!dirty || file.saving} aria-keyshortcuts="Control+S">
          Save
        </Button>
      </div>
      {file.saveError && (
        <div role="alert" className="shrink-0 bg-fail-soft px-3 py-1.5 text-[12.5px] text-fail-ink">
          Could not save: {file.saveError}
        </div>
      )}
      {file.diskChanged && (
        <div role="alert" className="flex shrink-0 items-center gap-3 bg-warn-soft px-3 py-1.5 text-[12.5px] text-warn-ink">
          <span className="flex-1">This file changed on disk while you had unsaved edits.</span>
          <Button size="sm" onClick={onReload}>
            Load the new version
          </Button>
          <Button size="sm" variant="ghost" onClick={onKeepMine}>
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
            <CodeEditor path={file.path} value={file.content} onChange={onChange} labelledBy={labelId} />
          </Suspense>
        )}
      </div>
    </div>
  );
}
