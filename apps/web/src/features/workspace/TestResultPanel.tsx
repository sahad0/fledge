import { useEffect, useRef, useState } from "react";
import type { TestRunResponse } from "@fledge/core";
import { X } from "lucide-react";

import { stripAnsi } from "../../api/contract.ts";
import { errorMessage } from "../../api/errors.ts";
import { IconButton } from "../../components/ui/Button.tsx";
import { cx } from "../../lib/cx.ts";
import { testCounts } from "../../lib/events.ts";
import { formatDuration } from "../../lib/format.ts";

export type TestState =
  | { readonly kind: "idle" }
  | { readonly kind: "running" }
  | { readonly kind: "done"; readonly result: TestRunResponse }
  | { readonly kind: "error"; readonly error: unknown };

function verdict(result: TestRunResponse): { tone: string; text: string } {
  if (result.timedOut) return { tone: "text-warn", text: "Timed out" };
  return result.ok ? { tone: "text-pass", text: "Passed" } : { tone: "text-fail", text: "Failed" };
}

/** A docked panel above the status bar, like an editor's output pane. The workspace stays usable. */
export function TestResultPanel({ state, command, onClose }: { state: TestState; command: string | null; onClose: () => void }) {
  const [showOutput, setShowOutput] = useState(true);
  const heading = useRef<HTMLHeadingElement>(null);

  // Moves focus to the result when a run finishes, so keyboard and screen reader users hear it.
  useEffect(() => {
    if (state.kind === "done" || state.kind === "error") heading.current?.focus();
    if (state.kind === "done") setShowOutput(!state.result.ok);
  }, [state]);

  if (state.kind === "idle") return null;
  const result = state.kind === "done" ? state.result : null;
  const outcome = result ? verdict(result) : null;

  return (
    <section
      aria-labelledby="test-result-heading"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      className="flex max-h-[40vh] shrink-0 flex-col border-t border-line bg-panel"
    >
      <div className="flex h-8 shrink-0 items-center gap-3 pr-2 pl-4">
        <h2 id="test-result-heading" ref={heading} tabIndex={-1} className="m-0 text-[13px] font-semibold outline-none">
          Tests
        </h2>
        <span aria-live="polite" className="flex min-w-0 flex-1 items-center gap-3">
          {state.kind === "running" && <span className="text-fg-2">Running {command ?? "the test command"}…</span>}
          {state.kind === "error" && <span className="text-fail">{errorMessage(state.error)}</span>}
          {result && outcome && (
            <>
              <span className={cx("font-medium", outcome.tone)}>{outcome.text}</span>
              <span className="font-mono text-[12px]">{testCounts(result.passed, result.failed)}</span>
              <span className="min-w-0 truncate font-mono text-[12px] text-fg-3" title={result.command}>
                {result.command}
                {result.exitCode === null ? "" : `  exit ${result.exitCode}`}
                {`  ${formatDuration(result.durationMs)}`}
              </span>
            </>
          )}
        </span>
        {result && (
          <button type="button" aria-expanded={showOutput} onClick={() => setShowOutput(!showOutput)} className="px-2 text-fg-2 hover:text-fg">
            {showOutput ? "Hide output" : "Show output"}
          </button>
        )}
        <IconButton label="Close test result" icon={<X size={12} />} onClick={onClose} />
      </div>
      {result && showOutput && (
        <div className="min-h-0 overflow-auto border-t border-line bg-base">
          {result.outputTruncated && <p className="m-0 px-4 pt-2 text-fg-3">Showing the last 16 KB of output.</p>}
          <pre className="m-0 px-4 py-2 font-mono text-[12px] leading-[18px] whitespace-pre-wrap text-fg">{stripAnsi(result.output) || "(no output)"}</pre>
        </div>
      )}
    </section>
  );
}
