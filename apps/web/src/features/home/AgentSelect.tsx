import { useId } from "react";

import { useClient } from "../../api/context.tsx";
import { useAsync } from "../../hooks/useAsync.ts";

/** Which agent the candidate plans to use; recorded on the session. Hidden if tools fail to load. */
export function AgentSelect({ value, onChange }: { value: string | null; onChange: (value: string | null) => void }) {
  const client = useClient();
  const id = useId();
  const { state } = useAsync(() => client.getTools(), [client]);
  if (state.status !== "success") return null;
  const tools = state.data.tools;
  return (
    <>
      <label htmlFor={id} className="sr-only">
        Agent
      </label>
      <select
        id={id}
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value === "" ? null : event.target.value)}
        className="h-[38px] w-[150px] shrink-0 rounded-[9px] border border-line bg-surface px-2.5 text-[13px] focus-visible:border-accent"
      >
        {tools.map((tool) => (
          <option key={tool.kind} value={tool.kind} disabled={!tool.installed}>
            {tool.installed ? tool.label : `${tool.label} (not installed)`}
          </option>
        ))}
        <option value="">No agent</option>
      </select>
    </>
  );
}
