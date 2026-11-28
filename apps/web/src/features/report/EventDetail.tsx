import type { FledgeEvent, Json } from "@fledge/core";

import { stripAnsi } from "../../api/contract.ts";
import { DiffView } from "../../components/DiffView.tsx";
import { actorLabel, testCounts } from "../../lib/events.ts";
import { formatDateTime } from "../../lib/format.ts";

const text = (value: Json | undefined): string | null => (typeof value === "string" && value !== "" ? value : null);
const num = (value: Json | undefined): number | null => (typeof value === "number" ? value : null);

function Block({ label, children }: { label: string; children: string }) {
  return (
    <div className="mt-2">
      <div className="mb-1 text-[11.5px] font-semibold tracking-[0.05em] text-muted uppercase">{label}</div>
      <pre className="m-0 max-h-[280px] overflow-auto rounded-lg border border-line bg-paper px-3 py-2 font-mono text-[12px] leading-[1.5] whitespace-pre-wrap">
        {children}
      </pre>
    </div>
  );
}

function Fields({ rows }: { rows: ReadonlyArray<[string, string | null]> }) {
  const shown = rows.filter((row): row is [string, string] => row[1] !== null);
  if (shown.length === 0) return null;
  return (
    <dl className="m-0 mt-1 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-0.5 text-[12.5px]">
      {shown.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="text-muted">{key}</dt>
          <dd className="m-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const pretty = (value: Json | undefined) => (value === undefined || value === null ? null : typeof value === "string" ? value : JSON.stringify(value, null, 2));

/** Everything the log holds for one event, shown when its timeline row is expanded. */
export function EventDetail({ event }: { event: FledgeEvent }) {
  const data = event.data;
  const meta: [string, string | null][] = [
    ["By", actorLabel(event)],
    ["At", formatDateTime(event.ts)],
    ["Event", `#${event.seq} · ${event.type}`],
  ];
  return (
    <div className="px-4 pt-1 pb-3 pl-[86px]">
      <Fields rows={meta} />
      {(() => {
        switch (event.type) {
          case "prompt.submitted":
            return text(data.text) && <Block label="Prompt">{text(data.text)!}</Block>;
          case "agent.response":
            return text(data.text) && <Block label="Response">{text(data.text)!}</Block>;
          case "tool.call": {
            const input = pretty(data.input);
            return (
              <>
                <Fields rows={[["Tool", text(data.tool)], ["Kind", text(data.kind)]]} />
                {input && <Block label="Input">{input}</Block>}
              </>
            );
          }
          case "tool.result": {
            const output = pretty(data.output);
            return (
              <>
                <Fields rows={[["Tool", text(data.tool)], ["Status", text(data.status)]]} />
                {output && <Block label="Output">{output}</Block>}
              </>
            );
          }
          case "file.edit": {
            const diff = text(data.diff);
            return (
              <>
                <Fields rows={[["File", text(data.path)]]} />
                {diff ? (
                  <div className="mt-2 overflow-hidden rounded-lg border border-line">
                    <DiffView diff={diff} className="max-h-[360px] overflow-y-auto" />
                  </div>
                ) : (
                  <p className="mt-2 mb-0 text-[12.5px] text-muted">No diff was recorded for this edit.</p>
                )}
              </>
            );
          }
          case "command.run": {
            const exit = num(data.exitCode);
            const output = text(data.output);
            return (
              <>
                <Block label="Command">{text(data.command) ?? ""}</Block>
                <Fields rows={[["Exit code", exit === null ? null : String(exit)]]} />
                {output && <Block label="Output">{stripAnsi(output)}</Block>}
              </>
            );
          }
          case "test.run":
            return (
              <Fields
                rows={[
                  ["Command", text(data.command)],
                  ["Result", testCounts(num(data.passed), num(data.failed)) || (data.ok === true ? "Passed" : data.ok === false ? "Failed" : null)],
                  ["Runner", text(data.runner)],
                  ["Started from", text(data.origin)],
                ]}
              />
            );
          case "git.commit":
            return (
              <Fields
                rows={[
                  ["Commit", text(data.sha)],
                  ["Message", text(data.message)],
                  ["Files changed", num(data.filesChanged) === null ? null : String(num(data.filesChanged))],
                ]}
              />
            );
          case "session.start":
          case "session.end":
            return null;
        }
      })()}
    </div>
  );
}
