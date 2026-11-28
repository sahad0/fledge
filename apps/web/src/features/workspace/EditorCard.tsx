import type { ChangesResponse } from "@fledge/core";

import { Card } from "../../components/ui/Card.tsx";
import { EmptyState } from "../../components/ui/States.tsx";
import { panelId, tabId, Tabs, type TabItem } from "../../components/ui/Tabs.tsx";
import type { AsyncState } from "../../hooks/useAsync.ts";
import { baseName, plural } from "../../lib/format.ts";
import { AttributionStrip } from "./AttributionStrip.tsx";
import { ChangesView } from "./ChangesView.tsx";
import { FilePane } from "./FilePane.tsx";
import { isDirty, type useOpenFiles } from "./useOpenFiles.ts";
import type { LastEdit } from "./useSessionEvents.ts";

/** Not a valid workspace path, so it never collides with a file tab. */
export const CHANGES_TAB = ":changes";
const PREFIX = "editor";

type OpenFiles = ReturnType<typeof useOpenFiles>;

/** Centre card: a tab per open file plus the Changes tab, as in the design. */
export function EditorCard({
  openFiles,
  active,
  onActivate,
  onCloseFile,
  changes,
  onReloadChanges,
  onOpenFile,
  edits,
  provider,
}: {
  openFiles: OpenFiles;
  active: string;
  onActivate: (id: string) => void;
  onCloseFile: (path: string) => void;
  changes: AsyncState<ChangesResponse>;
  onReloadChanges: () => void;
  onOpenFile: (path: string) => void;
  edits: ReadonlyMap<string, LastEdit>;
  provider: string | null;
}) {
  const changeCount = changes.data?.files.length;
  const tabs: TabItem[] = [
    ...openFiles.files.map((file) => ({
      id: file.path,
      name: file.path,
      label: baseName(file.path),
      badge: isDirty(file) ? (
        <span className="size-2 shrink-0 rounded-full bg-warn" role="img" aria-label="unsaved changes" />
      ) : undefined,
      onClose: () => onCloseFile(file.path),
    })),
    {
      id: CHANGES_TAB,
      name: "Changes",
      label: changeCount === undefined ? "Changes" : `Changes · ${plural(changeCount, "file")}`,
    },
  ];
  const showEmpty = active !== CHANGES_TAB && !openFiles.files.some((file) => file.path === active);

  return (
    <Card aria-label="Editor" className="h-full">
      <Tabs items={tabs} value={showEmpty ? null : active} onChange={onActivate} label="Open files and changes" idPrefix={PREFIX} />
      {/* Every open file stays mounted so switching tabs keeps its undo history and scroll. */}
      {openFiles.files.map((file, index) => (
        <div
          key={file.path}
          role="tabpanel"
          id={panelId(PREFIX, file.path)}
          aria-labelledby={tabId(PREFIX, file.path)}
          hidden={file.path !== active}
          className="min-h-0 flex-1 flex-col [&:not([hidden])]:flex"
        >
          <FilePane
            file={file}
            labelId={`${PREFIX}-path-${index}`}
            onChange={(content) => openFiles.change(file.path, content)}
            onSave={() => void openFiles.save(file.path)}
            onReload={() => void openFiles.reload(file.path)}
            onKeepMine={() => openFiles.keepMine(file.path)}
          />
          <AttributionStrip edit={edits.get(file.path)} change={changes.data?.files.find((item) => item.path === file.path)} provider={provider} />
        </div>
      ))}
      <div
        role="tabpanel"
        id={panelId(PREFIX, CHANGES_TAB)}
        aria-labelledby={tabId(PREFIX, CHANGES_TAB)}
        hidden={active !== CHANGES_TAB}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <ChangesView changes={changes} provider={provider} onRetry={onReloadChanges} onOpenFile={onOpenFile} />
      </div>
      {showEmpty && (
        <EmptyState title="No file open" className="flex-1">
          Choose a file from the list on the left to read or edit it.
        </EmptyState>
      )}
    </Card>
  );
}
