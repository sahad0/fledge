import { useEffect, useRef, useState } from "react";
import type { TestRunResponse } from "@fledge/core";
import { X } from "lucide-react";

import { stripAnsi } from "../../api/contract.ts";
import { errorMessage } from "../../api/errors.ts";
import { IconButton } from "../../components/ui/Button.tsx";
import { Pill } from "../../components/ui/Pill.tsx";
import { testCounts } from "../../lib/events.ts";
import { formatDuration } from "../../lib/format.ts";

export type TestState =
  | { readonly kind: "idle" }
  | { readonly kind: "running" }
  | { readonly kind: "done"; readonly result: TestRunResponse }
  | { readonly kind: "error"; readonly error: unknown };

function verdict(result: TestRunResponse): { tone: "accent" | "fail" | "warn"; text: string } {
  if (result.timedOut) return { tone: "warn", text: "Timed out" };
  return result.ok ? { tone: "accent", text: "Passed" } : { tone: "fail", text: "Failed" };
}

/** Floating result under the Run tests button; the workspace stays usable behind it. */
export function TestResultPanel({ state, onClose }: { state: TestState; onClose: () => void }) {
  const [showOutput, setShowOutput] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (state.kind === "done" || state.kind === "error") heading.current?.focus();
    setShowOutput(false);
  }, [state]);

  if (state.kind === "idle") return null;

  return (
    <section
      aria-labelledby="test-result-heading"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      className="absolute top-[calc(100%_+_8px)] right-0 z-40 flex max-h-[70vh] w-[460px] flex-col overflow-hidden rounded-card border border-line bg-surface shadow-[0_18px_40px_-18px_rgb(27_31_26/0.35)]"
    >
      <div className="flex items-center gap-2 border-b border-line py-2 pr-2 pl-3.5">
        <h2 id="test-result-heading" ref={heading} tabIndex={-1} className="m-0 flex-1 text-[13.5px] font-semibold outline-none">
          {state.kind === "running" ? "Running tests…" : "Test run"}
        </h2>
        <IconButton label="Close test result" icon={<X size={15} />} onClick={onClose} />
      </div>
      <div aria-live="polite" className="min-h-0 overflow-y-auto px-3.5 py-3 text-[13px]">
        {state.kind === "running" && <p className="m-0 text-muted">The task's test command is running in the workspace. This can take a few minutes.</p>}
        {state.kind === "error" && <p className="m-0 text-fail-ink">{errorMessage(state.error)}</p>}
        {state.kind === "done" && <Result result={state.result} showOutput={showOutput} onToggle={() => setShowOutput(!showOutput)} />}
      </div>
    </section>
  );
}

function Result({ result, showOutput, onToggle }: { result: TestRunResponse; showOutput: boolean; onToggle: () => void }) {
  const { tone, text } = verdict(result);
  const counts = testCounts(result.passed, result.failed);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={tone} dot>
          {text}
        </Pill>
        {counts && <span className="font-semibold tabular-nums">{counts}</span>}
        <span className="text-muted">
          {result.exitCode === null ? "" : `exit ${result.exitCode} · `}
          {formatDuration(result.durationMs)}
        </span>
      </div>
      <p className="mt-2 mb-0 truncate font-mono text-[12px] text-muted" title={result.command}>
        {result.runner ? `${result.runner}: ` : ""}
        {result.command}
      </p>
      <button type="button" aria-expanded={showOutput} onClick={onToggle} className="mt-2.5 text-[12.5px] font-semibold text-accent-ink underline">
        {showOutput ? "Hide output" : "Show output"}
      </button>
      {showOutput && (
        <>
          {result.outputTruncated && <p className="mt-2 mb-0 text-[12px] text-muted">Showing the last 16 KB of output.</p>}
          <pre className="mt-2 mb-0 max-h-[340px] overflow-auto rounded-lg bg-term p-3 font-mono text-[12px] leading-[1.5] whitespace-pre-wrap text-term-ink">
            {stripAnsi(result.output) || "(no output)"}
          </pre>
        </>
      )}
    </>
  );
}
