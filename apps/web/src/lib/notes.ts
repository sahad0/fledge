import type { CandidateNote } from "@fledge/core";

import { NOTE_MAX_CHARS } from "../api/contract.ts";

export interface PlacedNotes {
  /** Notes keyed by the `firstSeq` of the turn they sit beside, oldest first. */
  readonly byTurn: ReadonlyMap<number, ReadonlyArray<CandidateNote>>;
  /** Notes with no event, or whose event comes before every shown turn. */
  readonly general: ReadonlyArray<CandidateNote>;
}

const byCreated = (a: CandidateNote, b: CandidateNote) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/**
 * Places each note beside the turn whose seq range holds its event, the same way key moments are
 * placed. `turnStarts` are the turns' first seqs in ascending order.
 */
export function placeNotes(notes: ReadonlyArray<CandidateNote>, turnStarts: ReadonlyArray<number>): PlacedNotes {
  const byTurn = new Map<number, CandidateNote[]>();
  const general: CandidateNote[] = [];
  for (const note of [...notes].sort(byCreated)) {
    const owner = note.seq === null ? undefined : turnStarts.findLast((start) => start <= note.seq!);
    if (owner === undefined) {
      general.push(note);
      continue;
    }
    const list = byTurn.get(owner) ?? [];
    list.push(note);
    byTurn.set(owner, list);
  }
  return { byTurn, general };
}

/** Trimmed note text, or null when there is nothing to save. */
export function cleanNoteText(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  return trimmed.slice(0, NOTE_MAX_CHARS);
}
