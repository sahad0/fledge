import { useId, useState, type KeyboardEvent } from "react";
import type { CandidateNote } from "@fledge/core";

import { NOTE_MAX_CHARS } from "../../api/contract.ts";
import { errorMessage } from "../../api/errors.ts";
import { cx } from "../../lib/cx.ts";
import { cleanNoteText } from "../../lib/notes.ts";

/** What the report can do with notes; absent on a shared report, which is read-only. */
export interface NoteActions {
  readonly add: (seq: number | null, text: string) => Promise<void>;
  readonly update: (id: string, text: string) => Promise<void>;
  readonly remove: (id: string) => Promise<void>;
}

const quiet = "font-sans text-[12px] leading-5 text-ink-2 underline hover:text-ink disabled:opacity-50";

function NoteEditor({ initial, label, onSave, onCancel }: { initial: string; label: string; onSave: (text: string) => Promise<void>; onCancel: () => void }) {
  const id = useId();
  const [text, setText] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const clean = cleanNoteText(text);

  const save = async () => {
    if (clean === null || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(clean);
    } catch (caught) {
      setError(caught);
      setSaving(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void save();
    }
  };

  return (
    <div className="no-print">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <textarea
        id={id}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        maxLength={NOTE_MAX_CHARS}
        rows={4}
        autoFocus
        className="block w-full resize-y rounded border border-ink-3 bg-white px-2 py-1 font-sans text-[13px] leading-5 text-ink"
      />
      {error !== null && (
        <p role="alert" className="mt-1 mb-0 font-sans text-[12px] leading-5 text-concern">
          {errorMessage(error)}
        </p>
      )}
      <div className="mt-1 flex items-center gap-3">
        <button
          type="button"
          onClick={() => void save()}
          disabled={clean === null || saving}
          className="h-6 rounded border border-ink bg-ink px-2 font-sans text-[12px] font-medium text-paper disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save note"}
        </button>
        <button type="button" onClick={onCancel} disabled={saving} className={quiet}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** One note, set apart as the candidate's own words by a rule in the candidate's colour. */
function NoteView({ note, actions }: { note: CandidateNote; actions?: NoteActions }) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (editing && actions) {
    return (
      <NoteEditor
        initial={note.text}
        label="Edit your note"
        onCancel={() => setEditing(false)}
        onSave={async (text) => {
          await actions.update(note.id, text);
          setEditing(false);
        }}
      />
    );
  }

  return (
    <div className="keep-together border-l-2 border-human pl-3">
      <p className="m-0 font-sans text-[12px] leading-5 font-medium text-ink-3">Candidate's note</p>
      <p className="m-0 font-sans text-[13px] leading-5 break-words whitespace-pre-line text-ink">{note.text}</p>
      {actions && (
        <p className="no-print m-0 flex gap-3">
          <button type="button" className={quiet} onClick={() => setEditing(true)} disabled={deleting}>
            Edit
          </button>
          <button
            type="button"
            className={quiet}
            disabled={deleting}
            onClick={async () => {
              setDeleting(true);
              setError(null);
              try {
                await actions.remove(note.id);
              } catch (caught) {
                setError(caught);
                setDeleting(false);
              }
            }}
          >
            {deleting ? "Deleting…" : "Delete"}
          </button>
        </p>
      )}
      {error !== null && (
        <p role="alert" className="m-0 font-sans text-[12px] leading-5 text-concern">
          {errorMessage(error)}
        </p>
      )}
    </div>
  );
}

/** A list of notes and, when editable, a way to add one at `seq` (null for a general note). */
export function NoteList({
  notes,
  seq,
  actions,
  addLabel,
  className,
}: {
  notes: ReadonlyArray<CandidateNote>;
  seq: number | null;
  actions?: NoteActions;
  addLabel: string;
  className?: string;
}) {
  const [adding, setAdding] = useState(false);
  if (notes.length === 0 && !actions) return null;
  return (
    <div className={cx("flex flex-col gap-3", className)}>
      {notes.map((note) => (
        <NoteView key={note.id} note={note} actions={actions} />
      ))}
      {actions &&
        (adding ? (
          <NoteEditor
            initial=""
            label={addLabel}
            onCancel={() => setAdding(false)}
            onSave={async (text) => {
              await actions.add(seq, text);
              setAdding(false);
            }}
          />
        ) : (
          <p className="no-print m-0">
            <button type="button" className="font-sans text-[12px] leading-5 text-ink-3 hover:text-ink hover:underline" onClick={() => setAdding(true)}>
              {addLabel}
            </button>
          </p>
        ))}
    </div>
  );
}
