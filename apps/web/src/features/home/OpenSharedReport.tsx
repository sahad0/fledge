import { useRef, useState, type ChangeEvent } from "react";
import { Link, useNavigate } from "react-router";

import { useClient } from "../../api/context.tsx";
import { ApiError, errorMessage } from "../../api/errors.ts";
import { Button } from "../../components/ui/Button.tsx";
import { InlineError } from "../../components/ui/States.tsx";
import { keepOpenedReport, sharedReportPath } from "../report/sharedReports.ts";

/** The server refuses bundles over 20 MB (BUNDLE_MAX_BYTES); say so before uploading one. */
const MAX_BYTES = 20 * 1024 * 1024;

/** "Open a shared report": pick a bundle file, have the server check it, show it read-only. */
export function OpenSharedReport() {
  const client = useClient();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file === undefined) return;
    setError(null);
    if (file.size > MAX_BYTES) {
      setError(new ApiError("payload_too_large", "", 413));
      return;
    }
    setOpening(true);
    try {
      let bundle: unknown;
      try {
        bundle = JSON.parse(await file.text());
      } catch {
        throw new ApiError("invalid_bundle", "", 400);
      }
      const inspection = await client.inspectBundle(bundle);
      navigate(sharedReportPath(keepOpenedReport({ inspection, fileName: file.name })));
    } catch (caught) {
      setError(caught);
      setOpening(false);
    }
  };

  return (
    <div className="flex flex-col items-end">
      <input ref={input} type="file" accept=".json,application/json" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(event) => void onFile(event)} />
      <Button onClick={() => input.current?.click()} disabled={opening}>
        {opening ? "Checking the file…" : "Open a shared report"}
      </Button>
      {__FLEDGE_MOCK__ && (
        <p className="mt-1 mb-0 text-[12px] text-fg-3">
          Sample:{" "}
          <Link to={sharedReportPath("sample-verified")} className="text-fg-2 underline hover:text-fg">
            intact file
          </Link>
          ,{" "}
          <Link to={sharedReportPath("sample-altered")} className="text-fg-2 underline hover:text-fg">
            altered file
          </Link>
        </p>
      )}
      {error !== null && <InlineError className="mt-2 self-stretch">{errorMessage(error)}</InlineError>}
    </div>
  );
}
