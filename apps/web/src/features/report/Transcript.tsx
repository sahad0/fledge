import { useEffect, useState } from "react";
import type { CandidateNote, KeyMoment } from "@fledge/core";

import { cx } from "../../lib/cx.ts";
import { formatClock } from "../../lib/format.ts";
import type { PlacedNotes } from "../../lib/notes.ts";
import type { RoomEntry, Turn, TurnLine } from "../../lib/turns.ts";
import { NoteList, type NoteActions } from "./Notes.tsx";

/** Long sessions show this many turns until the reader asks for the rest. */
const FIRST = 30;

const MARKER = {
  strength: "rounded-full bg-strength",
  concern: "bg-concern",
  neutral: "rounded-full border border-ink-3",
} as const;
const TITLE = { strength: "text-strength", concern: "text-concern", neutral: "text-ink" } as const;
const KIND_WORD = { strength: "Strength", concern: "Concern", neutral: "Note" } as const;

function Moment({ moment }: { moment: KeyMoment }) {
  return (
    <div className="mb-3 last:mb-0">
      <p className={cx("m-0 flex items-center gap-2 font-sans text-[13px] leading-6 font-semibold", TITLE[moment.kind])}>
        <i aria-hidden="true" className={cx("size-2 shrink-0", MARKER[moment.kind])} />
        <span className="sr-only">{KIND_WORD[moment.kind]}: </span>
        {moment.title}
      </p>
      {moment.detail && <p className="m-0 font-serif text-[13px] leading-5 text-ink-2">{moment.detail}</p>}
    </div>
  );
}

function Line({ line }: { line: TurnLine }) {
  return (
    <li className="flex gap-0">
      <span className="w-14 shrink-0 text-ink-3">{line.kind}</span>
      <span className={cx("min-w-0 break-words", line.byHand && "text-ink", line.failed && "text-concern")}>
        {line.text}
        {line.byHand && (line.kind === "edit" ? ", by hand" : ", by you")}
      </span>
    </li>
  );
}

type Item = { readonly room: false; readonly line: TurnLine } | { readonly room: true; readonly entry: RoomEntry };

/** The turn's lines with the room's entries placed where they happened among them. */
export function interleave(lines: ReadonlyArray<TurnLine>, room: ReadonlyArray<RoomEntry>): Item[] {
  const items: Item[] = [];
  for (let index = 0; index <= lines.length; index += 1) {
    for (const entry of room) if (entry.at === index) items.push({ room: true, entry });
    const line = lines[index];
    if (line !== undefined) items.push({ room: false, line });
  }
  return items;
}

const ROOM_WORD: Record<RoomEntry["kind"], string> = {
  consent: "agree",
  joined: "joined",
  left: "left",
  question: "asked",
  snippet: "snip",
  timer: "timer",
  paused: "pause",
  resumed: "resume",
  files: "files",
  ended: "ended",
};

/**
 * What the room did, set apart from the work: a hairline rule on the left, sans text, quieter
 * ink. Questions and snippets are shown in full.
 */
function RoomItem({ entry }: { entry: RoomEntry }) {
  return (
    <li className="my-1.5 flex gap-0 border-l border-rule pl-2 font-sans text-[12.5px] leading-5 text-ink-3" data-room={entry.kind}>
      <span className="w-12 shrink-0 font-mono">
        <span className="sr-only">Room: </span>
        {ROOM_WORD[entry.kind]}
      </span>
      {entry.kind === "question" ? (
        <span className="min-w-0">
          <span className="text-ink-2">{entry.who} asked:</span>
          <span className="mt-0.5 block font-serif text-[14px] leading-[21px] whitespace-pre-line text-ink-2 [overflow-wrap:anywhere]">{entry.text}</span>
        </span>
      ) : entry.kind === "snippet" ? (
        <span className="min-w-0 flex-1">
          <span className="text-ink-2">
            {entry.who} offered a snippet{entry.language === null ? "" : ` (${entry.language})`}:
          </span>
          <code className="mt-0.5 block font-mono text-[12px] leading-[18px] whitespace-pre-wrap text-ink-2 [overflow-wrap:anywhere]">{entry.text}</code>
        </span>
      ) : (
        <span className="min-w-0 [overflow-wrap:anywhere]">{entry.text}</span>
      )}
    </li>
  );
}

function TurnRow({
  turn,
  startMs,
  notes,
  actions,
  unverified,
}: {
  turn: Turn;
  startMs: number;
  notes: ReadonlyArray<CandidateNote>;
  actions?: NoteActions;
  unverified: boolean;
}) {
  return (
    <section className="keep-together grid grid-cols-[64px_minmax(0,1fr)_200px] gap-x-6 border-b border-rule py-4">
      <div className="font-mono text-[12.5px] leading-6 text-ink-2">
        {formatClock((Date.parse(turn.ts) - startMs) / 1000)}
        <span className="block font-sans text-[12px] leading-4 text-ink-3">{turn.number === 0 ? "Start" : `Turn ${turn.number}`}</span>
        {unverified && (
          <span className="mt-1 flex items-center gap-1 font-sans text-[12px] leading-4 font-semibold text-concern">
            <i aria-hidden="true" className="size-1.5 shrink-0 bg-concern" />
            unverified
          </span>
        )}
      </div>
      <div>
        {turn.prompt === null ? (
          <p className="m-0 font-serif text-[15px] leading-6 text-ink-2 italic">Before the first prompt</p>
        ) : (
          <blockquote className="m-0 -indent-[0.42em] font-serif text-[15px] leading-6 whitespace-pre-line">{`“${turn.prompt.trim()}”`}</blockquote>
        )}
        {turn.room === undefined ? (
          turn.lines.length > 0 && (
            <ul className="mt-2 mb-0 list-none p-0 font-mono text-[12.5px] leading-5 text-ink-2">
              {turn.lines.map((line, index) => (
                <Line key={index} line={line} />
              ))}
            </ul>
          )
        ) : (
          <ul className="mt-2 mb-0 list-none p-0 font-mono text-[12.5px] leading-5 text-ink-2">
            {interleave(turn.lines, turn.room).map((item, index) =>
              item.room ? <RoomItem key={`r${index}`} entry={item.entry} /> : <Line key={index} line={item.line} />,
            )}
          </ul>
        )}
      </div>
      <div>
        {turn.moments.map((moment) => (
          <Moment key={moment.seq} moment={moment} />
        ))}
        <NoteList
          notes={notes}
          seq={turn.firstSeq}
          actions={actions}
          addLabel={turn.number === 0 ? "Add a note on the start" : `Add a note on turn ${turn.number}`}
          className={turn.moments.length > 0 ? "mt-3" : undefined}
        />
      </div>
    </section>
  );
}

const NO_NOTES: ReadonlyArray<CandidateNote> = [];

/** "What happened": the session as prompt turns, with key moments and the candidate's notes in the right margin. */
export function Transcript({
  turns,
  startMs,
  notes,
  actions,
  unverifiedFrom = null,
}: {
  turns: ReadonlyArray<Turn>;
  startMs: number;
  notes: PlacedNotes["byTurn"];
  actions?: NoteActions;
  /** First seq of the first turn of an altered log that can no longer be trusted. */
  unverifiedFrom?: number | null;
}) {
  const [all, setAll] = useState(false);
  // A printed report should hold every turn, not only the first screenful.
  useEffect(() => {
    const expand = () => setAll(true);
    window.addEventListener("beforeprint", expand);
    return () => window.removeEventListener("beforeprint", expand);
  }, []);
  const shown = all ? turns : turns.slice(0, FIRST);

  if (turns.length === 0) return <p className="mt-4 mb-0 font-serif text-[15px] leading-6 text-ink-2">Nothing was recorded after the session started.</p>;
  return (
    <>
      {shown.map((turn) => (
        <TurnRow key={turn.firstSeq} turn={turn} startMs={startMs} 
          notes={notes.get(turn.firstSeq) ?? NO_NOTES}
          actions={actions}
          unverified={unverifiedFrom !== null && turn.firstSeq >= unverifiedFrom}
        />
      ))}
      {!all && turns.length > FIRST && (
        <p className="no-print mt-4 mb-0">
          <button type="button" onClick={() => setAll(true)} className="font-sans text-[14px] text-ink underline">
            Show all {turns.length} turns
          </button>
        </p>
      )}
    </>
  );
}
