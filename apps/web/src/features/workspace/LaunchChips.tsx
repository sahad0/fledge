import type { TerminalKind, ToolInfo } from "@fledge/core";
import { Plus } from "lucide-react";

import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { cx } from "../../lib/cx.ts";

function hint(tool: ToolInfo): string {
  if (!tool.installed) return `Not installed. Install ${tool.label} and restart Fledge to use it here.`;
  const version = tool.version ? ` ${tool.version}.` : "";
  if (tool.kind === "shell") return `Opens a plain terminal in the workspace.${version}`;
  if (!tool.recorded) return `Opens in a new terminal. Fledge records the terminal, but not this tool's prompts and actions.${version}`;
  return `Opens in a new terminal. Its prompts, edits and commands are recorded.${version}`;
}

/** One chip per tool from /api/tools. Unavailable tools stay focusable so their reason can be read. */
export function LaunchChips({
  tools,
  activeKind,
  launching,
  onLaunch,
}: {
  tools: ReadonlyArray<ToolInfo>;
  activeKind: TerminalKind | null;
  launching: TerminalKind | null;
  onLaunch: (kind: TerminalKind) => void;
}) {
  return (
    <div className="flex shrink-0 flex-wrap gap-1.5 border-b border-line px-2.5 py-[9px]" role="group" aria-label="Start an agent or shell">
      {tools.map((tool, index) => {
        const unavailable = !tool.installed || launching !== null;
        const on = tool.kind === activeKind;
        return (
          <Tooltip key={tool.kind} content={hint(tool)} align={index === 0 ? "start" : index === tools.length - 1 ? "end" : "center"}>
            {(describedBy) => (
              <button
                type="button"
                {...describedBy}
                aria-disabled={unavailable}
                onClick={() => {
                  if (!unavailable) onLaunch(tool.kind);
                }}
                className={cx(
                  "inline-flex h-[29px] items-center gap-1 rounded-lg border px-2.5 text-[12.5px] font-semibold",
                  !tool.installed
                    ? "border-dashed border-line text-muted"
                    : on
                      ? "border-ink bg-ink text-white"
                      : "border-line bg-surface text-ink hover:border-line-strong",
                )}
              >
                {tool.installed && <Plus size={12} aria-hidden="true" />}
                {launching === tool.kind ? `Starting ${tool.label}…` : tool.label}
                {!tool.installed && <span className="sr-only"> (not installed)</span>}
              </button>
            )}
          </Tooltip>
        );
      })}
    </div>
  );
}
