import { Link, useParams } from "react-router";

import { useClient } from "../../api/context.tsx";
import { errorMessage } from "../../api/errors.ts";
import { LoadingState } from "../../components/ui/States.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { cx } from "../../lib/cx.ts";
import { verificationLines } from "../../lib/report.ts";
import { ReportBar } from "./ReportBar.tsx";
import { ReportSheet } from "./ReportSheet.tsx";
import { openedReport, type OpenedReport } from "./sharedReports.ts";

/** In mock mode, /shared/sample-verified, -altered and -rescored stand in for picked files. */
async function loadOpened(key: string, client: ReturnType<typeof useClient>): Promise<OpenedReport | null> {
  const kept = openedReport(key);
  if (kept !== null) return kept;
  if (__FLEDGE_MOCK__ && key.startsWith("sample-")) {
    const { inspectSampleBundle, SAMPLE_BUNDLES } = await import("../../mock/sampleBundles.ts");
    const kind = SAMPLE_BUNDLES.find((name) => `sample-${name}` === key);
    if (kind === undefined) return null;
    return { inspection: await inspectSampleBundle(client, kind), fileName: `fledge-fix-cart-total-rounding-${kind}.fledge.json` };
  }
  return null;
}

/** What the server found when it re-checked the file: one line, or one line per problem. */
function Verification({ opened }: { opened: OpenedReport }) {
  const { verified, report, bundledScoringVersion } = opened.inspection;
  const lines = verificationLines(verified, { bundled: bundledScoringVersion, current: report.scoringVersion });
  return (
    <div className="keep-together mb-6 border-b border-rule pb-4">
      <p className="m-0 font-mono text-[12px] leading-5 text-ink-2">Opened from a file · {opened.fileName}</p>
      {lines.map((line) => (
        <p
          key={line.text}
          role={line.tone === "warning" ? "alert" : undefined}
          className={cx("mt-1 mb-0 flex items-baseline gap-2 font-sans text-[14px] leading-[22px]", line.tone === "warning" ? "font-semibold text-concern" : "font-medium text-strength")}
        >
          <i aria-hidden="true" className={cx("size-2 shrink-0 translate-y-[-1px]", line.tone === "warning" ? "bg-concern" : "rounded-full bg-strength")} />
          {line.tone === "warning" && <span className="sr-only">Warning: </span>}
          {line.text}
        </p>
      ))}
    </div>
  );
}

/** /shared/:key: a report opened from a bundle file, re-verified by this copy of Fledge, read-only. */
export default function SharedReportPage() {
  const { key = "" } = useParams();
  const client = useClient();
  const { state, reload } = useAsync(() => loadOpened(key, client), [client, key]);
  const opened = state.data;

  return (
    <>
      <ReportBar session={opened?.inspection.session ?? null} fileName={opened?.fileName ?? ""} />
      <main className="print-flat min-h-0 flex-1 overflow-y-auto px-4 pt-6 pb-16">
        <article className="paper mx-auto max-w-[880px] bg-paper px-16 pt-12 pb-10 text-[14px] leading-[22px] text-ink">
          {state.status === "error" ? (
            <div role="alert">
              <h1 className="m-0 font-serif text-[24px] leading-8 font-medium">Could not open this file</h1>
              <p className="mt-2 mb-0 text-ink-2">{errorMessage(state.error)}</p>
              <button type="button" onClick={() => reload()} className="mt-4 text-ink underline">
                Try again
              </button>
            </div>
          ) : state.status === "loading" ? (
            <LoadingState label="Checking the file" lines={8} tone="paper" className="p-0" />
          ) : opened === null ? (
            <div>
              <title>Shared report · Fledge</title>
              <h1 className="m-0 font-serif text-[24px] leading-8 font-medium">This file is no longer open</h1>
              <p className="mt-2 mb-0 max-w-[560px] text-ink-2">
                Fledge keeps an opened file only while this tab shows it, and stores nothing. Open it again from the sessions page.
              </p>
              <Link to="/" className="mt-4 inline-block text-ink underline">
                Back to sessions
              </Link>
            </div>
          ) : (
            <ReportSheet
              report={opened.inspection.report}
              events={{ status: "success", data: opened.inspection.events, error: null }}
              notes={opened.inspection.notes}
              chain={{ checked: opened.inspection.verified.checked, firstBrokenSeq: opened.inspection.verified.firstBrokenSeq }}
              banner={<Verification opened={opened} />}
            />
          )}
        </article>
      </main>
    </>
  );
}
