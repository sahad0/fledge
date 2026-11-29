import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ConsentDescriptor, RoomView } from "@fledge/core";
import { Copy } from "lucide-react";

import { errorMessage } from "../../api/errors.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { useNow } from "../../hooks/useNow.ts";
import { cx } from "../../lib/cx.ts";
import { formatTimeOfDay } from "../../lib/feed.ts";
import { plural } from "../../lib/format.ts";
import { companyStatement, consentVerification } from "../../lib/company.ts";
import { connectionText, fileViewStatus, fileViewText, fitCount, personLabel, ROLE_LABELS, timerText, type RoomNotice } from "../../lib/room.ts";
import { RoomProblems } from "./RoomProblems.tsx";

/** One person in the room bar, never cut short. Roles show on wide windows. */
function Person({ person, view, probe = false }: { person: RosterEntryView; view: RoomView; probe?: boolean }) {
  const self = person.id === view.participantId;
  const label = `${personLabel(person, view.participantId)}${person.connected ? "" : ", not connected"}`;
  return (
    <li className="flex shrink-0 items-center gap-1.5 whitespace-nowrap" title={label} data-person={probe ? "" : undefined}>
      <i aria-hidden="true" className={cx("size-1.5 shrink-0 rounded-full", person.connected ? "bg-fg-2" : "border border-fg-3 bg-transparent")} />
      <span className={person.connected ? "text-fg" : "text-fg-3"}>{person.displayName}</span>
      <span className="shrink-0 text-fg-3 empty:hidden">
        {self ? "you" : <span className="hidden lg:inline">{ROLE_LABELS[person.role]}</span>}
        {person.connected ? null : self ? ", away" : <span className="hidden lg:inline">, away</span>}
      </span>
      {!person.connected && !self && <span className="shrink-0 text-fg-3 lg:hidden">away</span>}
    </li>
  );
}

type RosterEntryView = NonNullable<RoomView["roster"]>["participants"][number];

/**
 * The room bar's people: the count always, then whole names while they fit, then "and N more".
 * A hidden copy of every item is measured so no name is ever cut.
 */
function Roster({ view }: { view: RoomView }) {
  const people = view.roster?.participants ?? [];
  const list = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(people.length);

  useLayoutEffect(() => {
    const box = list.current;
    const probe = measure.current;
    if (box === null || probe === null) return;
    const fit = () => {
      const items = [...probe.querySelectorAll<HTMLElement>("[data-person]")].map((item) => item.offsetWidth);
      const mores = [...probe.querySelectorAll<HTMLElement>("[data-more]")].map((item) => item.offsetWidth);
      setShown(fitCount(items, box.clientWidth, 12, (hidden) => mores[hidden - 1] ?? 80));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [people, view.participantId]);

  const hidden = people.slice(shown);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <span className="shrink-0 text-fg-3">In the room ({people.length})</span>
      <div ref={list} className="relative flex min-w-0 flex-1 items-center overflow-hidden">
        <ul aria-label="In the room" className="m-0 flex list-none items-center gap-3 p-0">
          {people.slice(0, shown).map((person) => (
            <Person key={person.id} person={person} view={view} />
          ))}
          {hidden.length > 0 && (
            <li className="shrink-0 whitespace-nowrap text-fg-3" title={hidden.map((person) => personLabel(person, view.participantId)).join(", ")}>
              {shown === 0 ? `${people.length} people` : `and ${hidden.length} more`}
            </li>
          )}
        </ul>
        <div ref={measure} aria-hidden="true" className="invisible absolute top-0 left-0 flex gap-3 whitespace-nowrap">
          <ul className="m-0 flex list-none gap-3 p-0">
            {people.map((person) => (
              <Person key={person.id} person={person} view={view} probe />
            ))}
          </ul>
          {people.map((person, index) => (
            <span key={person.id} data-more="">
              {index + 1 === people.length ? `${people.length} people` : `and ${index + 1} more`}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** The interviewer's countdown, as information. */
function Timer({ view, now }: { view: RoomView; now: number }) {
  const timer = timerText(view.timer?.endsAt ?? null, now);
  if (timer === null || view.timer === null) return null;
  return (
    <span className="shrink-0 font-mono text-[12px] text-fg-2" title={`Timer set by ${view.timer.from.displayName}. It is information only: nothing happens when it reaches zero.`}>
      <span className="text-fg-3">timer </span>
      {timer.text}
    </span>
  );
}

/**
 * The 28px bar under the top bar while the workspace is shared: whether sharing is on, who is in
 * the room, the interviewer's timer, the connection, and pause or resume.
 */
export function RoomBar({ view, onPause, onResume, onOpenPanel, busy }: { view: RoomView; onPause: () => void; onResume: () => void; onOpenPanel: () => void; busy: boolean }) {
  const now = useNow(1000);
  const paused = view.phase === "paused";
  const connection = connectionText(view, now);
  const company = view.company?.name ?? "the interviewer";
  return (
    <div className="no-print flex h-7 shrink-0 items-center gap-4 overflow-hidden border-b border-line bg-panel pr-2 pl-4 text-[12.5px] whitespace-nowrap">
      <button type="button" onClick={onOpenPanel} className="flex shrink-0 items-center gap-2 font-medium" title="Open the Interview tab">
        {paused ? (
          <>
            <i aria-hidden="true" className="size-2 shrink-0 bg-warn" />
            <span className="text-warn">Sharing paused</span>
          </>
        ) : (
          <>
            <i aria-hidden="true" className="size-2 shrink-0 rounded-full bg-fg" />
            <span className="hidden md:inline">Shared live with {company}</span>
            <span className="md:hidden">Shared live</span>
          </>
        )}
      </button>
      <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-line" />
      <Roster view={view} />
      {connection !== null && (
        <span role="status" className={cx("min-w-0 shrink truncate", connection.tone === "warn" ? "text-warn" : "text-fg-2")} title={connection.text}>
          {view.connection.status === "reconnecting" ? (
            <>
              Reconnecting<span className="hidden lg:inline">, your work is kept</span>
            </>
          ) : (
            connection.text
          )}
        </span>
      )}
      <Timer view={view} now={now} />
      {view.phase === "paused" ? (
        <Button onClick={onResume} disabled={busy} className="h-6">
          {busy ? "Resuming…" : "Resume sharing"}
        </Button>
      ) : view.phase === "live" ? (
        <Button onClick={onPause} disabled={busy} className="h-6">
          Pause sharing
        </Button>
      ) : null}
    </div>
  );
}

/** One line under the room bar for something new: someone joined or left, a question, a file opened. */
export function RoomNoticeStrip({ notices, onShow, onDismiss }: { notices: ReadonlyArray<RoomNotice>; onShow: () => void; onDismiss: () => void }) {
  const latest = notices.at(-1);
  return (
    <div role="status" aria-live="polite" className="no-print">
      {latest !== undefined && (
        <div className="flex h-7 shrink-0 items-center gap-3 overflow-hidden border-b border-line bg-raised pr-2 pl-4 text-[12.5px] whitespace-nowrap">
          <i aria-hidden="true" className={cx("size-2 shrink-0", latest.kind === "joined" ? "rounded-full bg-warn" : "rounded-full bg-fg-2")} />
          <span className="font-mono text-[12px] text-fg-3">{formatTimeOfDay(latest.at)}</span>
          <span className="min-w-0 truncate font-medium" title={latest.text}>
            {latest.text}
          </span>
          {notices.length > 1 && <span className="shrink-0 text-fg-3">and {notices.length - 1} more</span>}
          <span className="flex-1" />
          <Button variant="ghost" onClick={onShow} className="h-6 px-2">
            Show
          </Button>
          <Button variant="ghost" onClick={onDismiss} className="h-6 px-2">
            Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}

function PanelSection({ id, title, count, children }: { id: string; title: string; count?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-8">
      <div className="flex h-9 items-center justify-between border-b border-line">
        <h2 id={id} className="m-0 text-[13px] font-semibold">
          {title}
        </h2>
        {count !== undefined && <span className="font-mono text-[12px] text-fg-3">{count}</span>}
      </div>
      {children}
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="m-0 py-3 text-fg-2">{children}</p>;
}

function SnippetBlock({ snippet }: { snippet: RoomView["snippets"][number] }) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(snippet.text);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  };
  return (
    <li className="border-b border-line py-3">
      <div className="flex items-baseline gap-3">
        <span className="min-w-0 truncate font-medium">{snippet.from.displayName}</span>
        <span className="font-mono text-[12px] text-fg-3">{formatTimeOfDay(snippet.sentAt)}</span>
        {snippet.language !== null && <span className="font-mono text-[12px] text-fg-3">{snippet.language}</span>}
        <span className="flex-1" />
        <span aria-live="polite" className="text-[12px] text-fg-2">
          {copied === "yes" ? "Copied" : copied === "failed" ? "Could not copy; select the text instead" : ""}
        </span>
        <Button onClick={() => void copy()} className="h-6 px-2" aria-label={`Copy the snippet from ${snippet.from.displayName}`}>
          <Copy size={11} strokeWidth={1.75} aria-hidden="true" />
          Copy
        </Button>
      </div>
      <pre className="mt-2 mb-0 max-h-[320px] overflow-auto border border-line bg-base px-3 py-2 font-mono text-[12.5px] leading-5 whitespace-pre text-fg">
        {snippet.text}
      </pre>
    </li>
  );
}

/** Who is asking, as the consent sheet said it: what the service states about the company. */
function WhoAsked({ descriptor, pinned }: { descriptor: ConsentDescriptor; pinned: boolean }) {
  const shown = consentVerification(companyStatement(descriptor.company), { company: descriptor.company.name, service: descriptor.service.name, known: pinned });
  return (
    <p className="mt-1 mb-0 text-fg-2 [overflow-wrap:anywhere]">
      <span className="font-medium text-fg">{shown.label}.</span> {shown.lines[0]}
    </p>
  );
}

/** The Interview tab: everything the room sent, kept for the whole interview. */
export function RoomPanel({ view, onPause, onResume, busy, error }: { view: RoomView; onPause: () => void; onResume: () => void; busy: boolean; error: unknown }) {
  const now = useNow(1000);
  const witness = view.witness;
  const company = view.company?.name ?? "the company";
  const timer = timerText(view.timer?.endsAt ?? null, now);
  const questions = [...view.questions].reverse();
  const snippets = [...view.snippets].reverse();
  const files = [...view.fileViews].reverse();
  const people = view.roster?.participants ?? [];
  const paused = view.phase === "paused";
  const live = view.phase === "live" || paused;

  return (
    <article className="mx-auto max-w-[760px] px-8 pt-8 pb-12">
      <h1 className="m-0 text-[20px] leading-7 font-semibold [overflow-wrap:anywhere]">Interview with {company}</h1>
      {view.consent?.descriptor != null && <WhoAsked descriptor={view.consent.descriptor} pinned={view.service?.keysPinned === true} />}
      <p className="mt-1 mb-0 font-mono text-[12px] text-fg-3 [overflow-wrap:anywhere]">
        {view.service?.name ?? "rooms service"} · {view.service?.origin} · you are {view.displayName}
      </p>

      <section aria-label="Sharing" className={cx("mt-6 border-l-2 pl-4", paused ? "border-warn" : "border-line-2")}>
        {paused ? (
          <>
            <p className="m-0 font-medium text-warn">Sharing is paused{view.pause !== null ? ` since ${formatTimeOfDay(view.pause.since)}` : ""}</p>
            <p className="m-0 text-fg-2">
              Interviewers see that you paused, since when, and how many events you recorded ({view.pause?.eventsWhilePaused ?? 0} so far), but no
              content, and they cannot open files. Pause is not off the record: everything is sent in full when you resume or the interview ends.
            </p>
          </>
        ) : view.phase === "live" ? (
          <>
            <p className="m-0 font-medium">Shared live</p>
            <p className="m-0 text-fg-2">Each event of this session goes to the room as it is recorded. Nothing else does.</p>
          </>
        ) : (
          <p className="m-0 font-medium">The interview has ended. Nothing more is shared.</p>
        )}
        {witness !== null && witness.lastSeq !== null && (
          <p className="mt-1 mb-0 font-mono text-[12px] text-fg-3">
            recorded 0–{witness.lastSeq} · sent {witness.sentThroughSeq === null ? "none" : `0–${witness.sentThroughSeq}`} · receipts{" "}
            {witness.receiptsThroughSeq === null ? "none" : `0–${witness.receiptsThroughSeq}`}
            {witness.contentPending > 0 ? ` · ${witness.contentPending} sent as hashes only, content follows` : ""}
          </p>
        )}
        {live && (
          <div className="mt-3">
            {paused ? (
              <Button onClick={onResume} disabled={busy}>
                {busy ? "Resuming…" : "Resume sharing"}
              </Button>
            ) : (
              <Button onClick={onPause} disabled={busy}>
                Pause sharing
              </Button>
            )}
          </div>
        )}
        {error !== null && <p role="alert" className="mt-2 mb-0 border-l-2 border-fail pl-3 text-fg">{errorMessage(error)}</p>}
        <RoomProblems view={view} now={now} className="mt-3" />
      </section>

      <PanelSection id="room-people" title="People" count={plural(people.length, "person", "people")}>
        <ul className="m-0 list-none p-0">
          {people.map((person) => (
            <li key={person.id} className="flex items-baseline gap-3 border-b border-line py-2">
              <span className={cx("min-w-0 [overflow-wrap:anywhere]", person.connected ? "text-fg" : "text-fg-3")}>{person.displayName}</span>
              <span className="shrink-0 text-fg-3">{person.id === view.participantId ? "you" : ROLE_LABELS[person.role]}</span>
              <span className="flex-1" />
              <span className="shrink-0 text-[12px] text-fg-3">{person.connected ? "connected" : "not connected"}</span>
            </li>
          ))}
        </ul>
        {view.rosterChanges.length > 0 && (
          <ol className="m-0 mt-2 list-none p-0 text-[12.5px] text-fg-2">
            {view.rosterChanges.map((change) => (
              <li key={`${change.rosterVersion}-${change.change}-${change.participant.id}`} className="flex gap-3 py-0.5">
                <span className="font-mono text-[12px] text-fg-3">{formatTimeOfDay(change.at)}</span>
                <span className="[overflow-wrap:anywhere]">
                  {change.participant.displayName} ({ROLE_LABELS[change.participant.role]}) {change.change === "joined" ? "joined" : "left"}
                </span>
              </li>
            ))}
          </ol>
        )}
        {timer !== null && view.timer !== null && (
          <p className="mt-3 mb-0 text-fg-2">
            Timer set by {view.timer.from.displayName}: <span className="font-mono">{timer.text}</span>. It is
            information only; nothing happens at zero.
          </p>
        )}
      </PanelSection>

      <PanelSection id="room-questions" title="Questions" count={view.questions.length > 0 ? String(view.questions.length) : undefined}>
        {questions.length === 0 ? (
          <Empty>No questions yet. They appear here and stay.</Empty>
        ) : (
          <ol className="m-0 list-none p-0">
            {questions.map((question) => (
              <li key={question.messageId} className="border-b border-line py-3">
                <p className="m-0 flex items-baseline gap-3">
                  <span className="min-w-0 truncate font-medium">{question.from.displayName}</span>
                  <span className="font-mono text-[12px] text-fg-3">{formatTimeOfDay(question.sentAt)}</span>
                </p>
                <p className="mt-1 mb-0 text-[14px] leading-[22px] whitespace-pre-wrap [overflow-wrap:anywhere]">{question.text}</p>
              </li>
            ))}
          </ol>
        )}
      </PanelSection>

      <PanelSection id="room-snippets" title="Snippets" count={view.snippets.length > 0 ? String(view.snippets.length) : undefined}>
        <p className="m-0 pt-3 text-fg-2">Fledge never runs or applies a snippet. Read it before you use it, and do not run what you do not understand.</p>
        {snippets.length === 0 ? (
          <Empty>No snippets yet.</Empty>
        ) : (
          <ol className="m-0 list-none p-0">
            {snippets.map((snippet) => (
              <SnippetBlock key={snippet.messageId} snippet={snippet} />
            ))}
          </ol>
        )}
      </PanelSection>

      <PanelSection id="room-files" title="Files viewed" count={view.fileViews.length > 0 ? String(view.fileViews.length) : undefined}>
        {files.length === 0 ? (
          <Empty>No one has opened your files.</Empty>
        ) : (
          <ol className="m-0 list-none p-0">
            {files.map((file, index) => (
              <li key={`${file.seq ?? index}-${file.at}`} className="grid grid-cols-[64px_minmax(0,1fr)_auto] items-baseline gap-x-3 border-b border-line py-2">
                <span className="font-mono text-[12px] text-fg-3">{formatTimeOfDay(file.at)}</span>
                <span className="[overflow-wrap:anywhere]">{fileViewText(file)}</span>
                <span className={cx("text-[12px]", file.status === "ok" ? "text-fg-2" : "text-fg-3")}>{fileViewStatus(file.status)}</span>
              </li>
            ))}
          </ol>
        )}
      </PanelSection>
    </article>
  );
}

/** Asks before pausing, and says plainly that pause is not off the record. */
export function PauseDialog({ open, busy, error, onClose, onConfirm }: { open: boolean; busy: boolean; error: unknown; onClose: () => void; onConfirm: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      title="Pause sharing?"
      actions={
        <>
          <Button onClick={onClose} disabled={busy}>
            Keep sharing
          </Button>
          <Button onClick={onConfirm} disabled={busy}>
            {busy ? "Pausing…" : "Pause sharing"}
          </Button>
        </>
      }
    >
      <p className="m-0">Interviewers stop seeing your work and cannot open files. They see that you paused, since when, and how many events you record.</p>
      <p className="mt-2 mb-0 text-fg">
        Pause is not off the record. Fledge keeps recording, and everything is sent in full when you resume or when the interview ends. It is in your
        report.
      </p>
      {error !== null && (
        <p role="alert" className="mt-2 mb-0 border-l-2 border-fail pl-3 text-fg">
          {errorMessage(error)}
        </p>
      )}
    </Dialog>
  );
}

/** Asks before leaving, and says what leaving does. */
export function LeaveDialog({ open, busy, error, onClose, onConfirm }: { open: boolean; busy: boolean; error: unknown; onClose: () => void; onConfirm: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      title="Leave the interview?"
      actions={
        <>
          <Button onClick={onClose} disabled={busy}>
            Stay
          </Button>
          <Button variant="danger" onClick={onConfirm} disabled={busy}>
            {busy ? "Leaving…" : "Leave and end it"}
          </Button>
        </>
      }
    >
      <p className="m-0">
        This ends the interview for everyone. Fledge records the end, finishes this session, sends the rest of the log and waits for the service's
        certificate. You cannot rejoin.
      </p>
      <p className="mt-2 mb-0">Your session and its report stay on this machine.</p>
      {error !== null && (
        <p role="alert" className="mt-2 mb-0 border-l-2 border-fail pl-3 text-fg">
          {errorMessage(error)}
        </p>
      )}
    </Dialog>
  );
}
