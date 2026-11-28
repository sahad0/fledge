import { useState } from "react";
import type { Task } from "@fledge/core";

import { Card, CardHeader } from "../../components/ui/Card.tsx";
import { Checkbox } from "../../components/ui/Checkbox.tsx";
import { EmptyState } from "../../components/ui/States.tsx";

const storageKey = (sessionId: string) => `fledge.checklist.${sessionId}`;

function loadTicks(sessionId: string): ReadonlyArray<boolean> {
  try {
    const raw = localStorage.getItem(storageKey(sessionId));
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((value) => value === true) : [];
  } catch {
    return [];
  }
}

/** Instructions plus a checklist the candidate can tick for themselves. Ticks stay in this browser. */
export function TaskCard({ sessionId, task }: { sessionId: string; task: Task | null }) {
  const [ticks, setTicks] = useState(() => loadTicks(sessionId));

  const toggle = (index: number, checked: boolean) => {
    const next = [...ticks];
    next[index] = checked;
    setTicks(next);
    try {
      localStorage.setItem(storageKey(sessionId), JSON.stringify(next));
    } catch {
      // Ticks are a personal aid; losing them on reload is acceptable.
    }
  };

  return (
    <Card aria-labelledby="task-heading" className="max-h-[52%] shrink-0">
      <CardHeader id="task-heading" title="Task" />
      {task === null ? (
        <EmptyState title="No task file" className="py-5">
          This workspace had no fledge.task.json when the session started. Work on what you were asked to do.
        </EmptyState>
      ) : (
        <div className="min-h-0 overflow-y-auto px-3.5 py-3">
          <p className="mt-0 mb-2.5 text-[13.5px] whitespace-pre-line">{task.instructions}</p>
          {task.checklist.length > 0 && (
            <fieldset className="m-0 border-0 p-0">
              <legend className="sr-only">Checklist</legend>
              {task.checklist.map((item, index) => (
                <Checkbox key={item} checked={ticks[index] ?? false} onChange={(checked) => toggle(index, checked)}>
                  {item}
                </Checkbox>
              ))}
              <p className="mt-2 mb-0 text-[12px] text-muted">For your own tracking. Ticks are not recorded.</p>
            </fieldset>
          )}
        </div>
      )}
    </Card>
  );
}
