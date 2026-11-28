import type { FileTreeNode, Task } from "@fledge/core";
import { Check } from "lucide-react";

import { ErrorState, LoadingState } from "../../components/ui/States.tsx";
import type { AsyncState } from "../../hooks/useAsync.ts";
import { usePersistentState } from "../../hooks/usePersistentState.ts";
import { cx } from "../../lib/cx.ts";
import type { FileMark } from "../../lib/tree.ts";
import { FileTree } from "./FileTree.tsx";

const isIndexList = (value: unknown): value is number[] => Array.isArray(value) && value.every((item) => Number.isInteger(item));

function SectionHead({ id, title, count }: { id: string; title: string; count?: string }) {
  return (
    <div className="flex h-9 shrink-0 items-center justify-between pr-3 pl-4">
      <h2 id={id} className="m-0 text-[13px] font-semibold">
        {title}
      </h2>
      {count !== undefined && <span className="font-mono text-[12px] text-fg-3">{count}</span>}
    </div>
  );
}

/** The task's checklist. Ticks are the candidate's own notes: kept in this browser, never recorded. */
function Checklist({ sessionId, items }: { sessionId: string; items: ReadonlyArray<string> }) {
  const [done, setDone] = usePersistentState<number[]>(`fledge.checklist.${sessionId}`, [], isIndexList);
  const toggle = (index: number) => setDone(done.includes(index) ? done.filter((item) => item !== index) : [...done, index]);
  return (
    <section aria-labelledby="task-heading" className="shrink-0 border-b border-line">
      <SectionHead id="task-heading" title="Task" count={items.length > 0 ? `${done.filter((index) => index < items.length).length} of ${items.length}` : undefined} />
      {items.length === 0 ? (
        <p className="m-0 px-4 pb-3 text-fg-2">No checklist in this task.</p>
      ) : (
        <ul className="m-0 list-none px-4 pt-0 pb-3">
          {items.map((item, index) => {
            const checked = done.includes(index);
            return (
              <li key={index}>
                <label className={cx("flex cursor-pointer gap-2 py-0.5", checked ? "text-fg-2" : "text-fg")}>
                  <input type="checkbox" checked={checked} onChange={() => toggle(index)} className="peer sr-only" />
                  <span
                    aria-hidden="true"
                    className={cx(
                      "mt-1 grid size-3 shrink-0 place-items-center rounded-[2px] border peer-focus-visible:outline peer-focus-visible:outline-1 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-fg",
                      checked ? "border-fg-2 bg-fg-2 text-panel" : "border-line-2",
                    )}
                  >
                    {checked && <Check size={9} strokeWidth={2.5} />}
                  </span>
                  {item}
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function Sidebar({
  width,
  sessionId,
  task,
  tree,
  marks,
  changedCount,
  activePath,
  onOpen,
  onReloadTree,
}: {
  width: number;
  sessionId: string;
  task: Task | null;
  tree: AsyncState<{ root: FileTreeNode }>;
  marks: ReadonlyMap<string, FileMark>;
  changedCount: number | null;
  activePath: string | null;
  onOpen: (path: string) => void;
  onReloadTree: () => void;
}) {
  return (
    <aside className="flex min-h-0 shrink-0 flex-col bg-panel" style={{ width }} aria-label="Task and files">
      <Checklist sessionId={sessionId} items={task?.checklist ?? []} />
      <section aria-labelledby="files-heading" className="flex min-h-0 flex-1 flex-col">
        <SectionHead id="files-heading" title="Files" count={changedCount === null ? undefined : `${changedCount} changed`} />
        <div className="min-h-0 flex-1 overflow-y-auto">
          {tree.data !== null ? (
            <FileTree root={tree.data.root} marks={marks} activePath={activePath} onOpen={onOpen} />
          ) : tree.status === "error" ? (
            <ErrorState error={tree.error} title="Could not list the files" onRetry={onReloadTree} />
          ) : (
            <LoadingState label="Loading files" lines={6} />
          )}
        </div>
      </section>
    </aside>
  );
}
