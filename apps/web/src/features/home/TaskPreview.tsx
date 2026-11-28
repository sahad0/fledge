import type { Task } from "@fledge/core";
import { Clock, FlaskConical, ListChecks } from "lucide-react";

import { Button } from "../../components/ui/Button.tsx";
import { plural } from "../../lib/format.ts";

/** What the folder's fledge.task.json says, before the session starts. */
export function TaskPreview({ task, onCancel, starting }: { task: Task | null; onCancel: () => void; starting: boolean }) {
  const other = (
    <Button size="sm" variant="ghost" onClick={onCancel} disabled={starting} className="mt-2 -ml-2.5">
      Choose another folder
    </Button>
  );
  if (task === null) {
    return (
      <div className="rounded-[10px] bg-warn-soft px-4 py-3 text-[13px] text-warn-ink">
        <p className="m-0 font-semibold">No task file in this folder</p>
        <p className="mt-1 mb-0">
          There is no fledge.task.json here. You can still start a session, but it will have no instructions, no test command and
          no time limit.
        </p>
        {other}
      </div>
    );
  }
  return (
    <div className="rounded-[10px] border border-line bg-paper px-4 py-3.5">
      <p className="m-0 text-[11.5px] font-semibold tracking-[0.06em] text-muted uppercase">Task found</p>
      <p className="mt-1 mb-0 text-[15px] font-semibold">{task.title}</p>
      <p className="mt-1.5 mb-0 line-clamp-4 text-[13px] whitespace-pre-line">{task.instructions}</p>
      <ul className="mt-3 mb-0 flex list-none flex-wrap gap-x-5 gap-y-1 p-0 text-[12.5px] text-muted">
        <li className="flex items-center gap-1.5">
          <Clock size={13} aria-hidden="true" />
          {task.timeLimitMinutes === null ? "No time limit" : `${task.timeLimitMinutes} minute time limit`}
        </li>
        <li className="flex items-center gap-1.5">
          <FlaskConical size={13} aria-hidden="true" />
          {task.testCommand === null ? "No test command" : <code className="font-mono">{task.testCommand}</code>}
        </li>
        {task.checklist.length > 0 && (
          <li className="flex items-center gap-1.5">
            <ListChecks size={13} aria-hidden="true" />
            {plural(task.checklist.length, "checklist item")}
          </li>
        )}
      </ul>
      {other}
    </div>
  );
}
