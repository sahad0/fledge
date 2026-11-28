/** Longest note a candidate can attach, in characters. */
export const NOTE_MAX_CHARS = 2_000;

/**
 * The candidate's own comment on their session (their right of reply). Notes are stored beside the
 * event log, not in it: they can be edited and deleted, so they are not covered by the hash chain.
 */
export interface CandidateNote {
  readonly id: string;
  readonly sessionId: string;
  /** The event the note is about; null for a note on the session as a whole. */
  readonly seq: number | null;
  readonly text: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}
