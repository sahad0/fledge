import { useState } from "react";
import type { CandidateNote, FledgeEvent } from "@fledge/core";
import { useNavigate, useParams } from "react-router";

import type { FledgeClient } from "../../api/client.ts";
import { useClient } from "../../api/context.tsx";
import { errorMessage } from "../../api/errors.ts";
import { InlineError, LoadingState } from "../../components/ui/States.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { bundleFileName, downloadJson } from "../../lib/report.ts";
import { DeleteSessionDialog } from "../home/DeleteSessionDialog.tsx";
import type { NoteActions } from "./Notes.tsx";
import { ReportBar } from "./ReportBar.tsx";
import { ReportSheet } from "./ReportSheet.tsx";

const PAGE = 2000;

async function loadAllEvents(client: FledgeClient, id: string): Promise<FledgeEvent[]> {
  const events: FledgeEvent[] = [];
  let after: number | null = -1;
  while (after !== null) {
    const page = await client.getEvents(id, after, PAGE);
    events.push(...page.events);
    after = page.nextAfterSeq;
  }
  return events;
}

/** /sessions/:id/report: the Dossier for a session on this machine, with the candidate's notes editable. */
export default function ReportPage() {
  const { id = "" } = useParams();
  const client = useClient();
  const report = useAsync(() => client.getReport(id), [client, id]);
  const events = useAsync(() => loadAllEvents(client, id), [client, id]);
  // Notes arrive with the report; edits replace the list locally instead of re-scoring the session.
  const [edited, setEdited] = useState<{ forId: string; notes: ReadonlyArray<CandidateNote> } | null>(null);
  const navigate = useNavigate();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);
  const data = report.state.data;
  const notes = edited?.forId === id ? edited.notes : (data?.notes ?? []);

  const setNotes = (change: (list: ReadonlyArray<CandidateNote>) => ReadonlyArray<CandidateNote>) => setEdited({ forId: id, notes: change(notes) });
  const noteActions: NoteActions = {
    add: async (seq, text) => {
      const note = await client.addNote(id, { text, seq });
      setNotes((list) => [...list, note]);
    },
    update: async (noteId, text) => {
      const note = await client.updateNote(id, noteId, { text });
      setNotes((list) => list.map((candidate) => (candidate.id === noteId ? note : candidate)));
    },
    remove: async (noteId) => {
      await client.deleteNote(id, noteId);
      setNotes((list) => list.filter((candidate) => candidate.id !== noteId));
    },
  };

  const exportBundle = async () => {
    if (data === null) return;
    setExporting(true);
    setExportError(null);
    try {
      const bundle = await client.getBundle(id);
      downloadJson(bundleFileName(bundle.session.taskTitle ?? bundle.session.title, bundle.session.createdAt), bundle);
    } catch (error) {
      setExportError(error);
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <ReportBar session={data?.session ?? null} onExport={() => void exportBundle()} exporting={exporting} onDelete={() => setConfirmDelete(true)} />
      <DeleteSessionDialog session={confirmDelete ? (data?.session ?? null) : null} onClose={() => setConfirmDelete(false)} onDeleted={() => navigate("/")} />
      <main className="print-flat min-h-0 flex-1 overflow-y-auto px-4 pt-6 pb-16">
        {exportError !== null && (
          <InlineError className="no-print mx-auto mb-4 max-w-[880px]">Could not export the report. {errorMessage(exportError)}</InlineError>
        )}
        <article className="paper mx-auto max-w-[880px] bg-paper px-16 pt-12 pb-10 text-[14px] leading-[22px] text-ink">
          {report.state.status === "error" && data === null ? (
            <div role="alert">
              <h1 className="m-0 font-serif text-[24px] leading-8 font-medium">Could not load this report</h1>
              <p className="mt-2 mb-0 text-ink-2">{errorMessage(report.state.error)}</p>
              <button type="button" onClick={() => report.reload()} className="mt-4 text-ink underline">
                Try again
              </button>
            </div>
          ) : data === null ? (
            <LoadingState label="Scoring the session" lines={8} tone="paper" className="p-0" />
          ) : (
            <ReportSheet
              report={data}
              events={events.state}
              onRetryEvents={() => events.reload()}
              notes={notes}
              noteActions={noteActions}
              chain={data.chain}
            />
          )}
        </article>
      </main>
    </>
  );
}
