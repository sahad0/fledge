import type { FileChange, Task } from "@fledge/core";

import { panelId, tabId, Tabs, type TabItem } from "../../components/ui/Tabs.tsx";
import { baseName } from "../../lib/format.ts";
import { FilePane } from "./FilePane.tsx";
import { TaskDoc } from "./TaskDoc.tsx";
import { isDirty, type useOpenFiles } from "./useOpenFiles.ts";

/** Not a valid workspace path, so it never collides with a file tab. */
export const TASK_TAB = ":task";
const PREFIX = "editor";

type OpenFiles = ReturnType<typeof useOpenFiles>;

/** The centre pane: the Task tab, then one tab per open file. */
export function EditorArea({
  openFiles,
  active,
  onActivate,
  onCloseFile,
  changes,
  task,
  title,
}: {
  openFiles: OpenFiles;
  active: string;
  onActivate: (id: string) => void;
  onCloseFile: (path: string) => void;
  changes: ReadonlyArray<FileChange>;
  task: Task | null;
  title: string;
}) {
  const tabs: TabItem[] = [
    { id: TASK_TAB, name: "Task", label: "Task" },
    ...openFiles.files.map((file) => ({
      id: file.path,
      name: file.path,
      label: baseName(file.path),
      badge: isDirty(file) ? <i className="size-1.5 shrink-0 rounded-full bg-fg-2" role="img" aria-label="unsaved" /> : undefined,
      onClose: () => onCloseFile(file.path),
    })),
  ];
  const current = tabs.some((tab) => tab.id === active) ? active : TASK_TAB;

  return (
    <section aria-label="Editor" className="flex min-h-0 min-w-0 flex-1 flex-col bg-base">
      <Tabs items={tabs} value={current} onChange={onActivate} label="Task and open files" idPrefix={PREFIX} />
      <div
        role="tabpanel"
        id={panelId(PREFIX, TASK_TAB)}
        aria-labelledby={tabId(PREFIX, TASK_TAB)}
        hidden={current !== TASK_TAB}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <TaskDoc task={task} title={title} />
      </div>
      {/* Every open file stays mounted so switching tabs keeps its undo history and scroll. */}
      {openFiles.files.map((file, index) => (
        <div
          key={file.path}
          role="tabpanel"
          id={panelId(PREFIX, file.path)}
          aria-labelledby={tabId(PREFIX, file.path)}
          hidden={file.path !== current}
          className="min-h-0 flex-1 flex-col [&:not([hidden])]:flex"
        >
          <FilePane
            file={file}
            change={changes.find((change) => change.path === file.path)}
            labelId={`${PREFIX}-path-${index}`}
            onChange={(content) => openFiles.change(file.path, content)}
            onSave={() => void openFiles.save(file.path)}
            onReload={() => void openFiles.reload(file.path)}
            onKeepMine={() => openFiles.keepMine(file.path)}
          />
        </div>
      ))}
    </section>
  );
}
