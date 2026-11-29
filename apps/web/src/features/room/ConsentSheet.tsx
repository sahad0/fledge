import { useEffect, useState, type ReactNode } from "react";
import type { ConsentDescriptor, RoomView } from "@fledge/core";

import { ApiError, errorMessage } from "../../api/errors.ts";
import { companyStatement, consentVerification } from "../../lib/company.ts";
import { cx } from "../../lib/cx.ts";
import { formatTimeOfDay } from "../../lib/feed.ts";
import { plural } from "../../lib/format.ts";
import {
  CHANGE_HOLD_MS,
  describeChange,
  descriptorChange,
  initialConsentScreen,
  nextConsentScreen,
  ROLE_LABELS,
  type ConsentScreenState,
} from "../../lib/room.ts";
import { RoomProblems } from "./RoomProblems.tsx";

/** Both answers look the same: neither is the expected one. */
const answer =
  "inline-flex h-9 min-w-[160px] items-center justify-center rounded border border-ink bg-transparent px-4 font-sans text-[14px] font-semibold text-ink enabled:hover:bg-[#ece6d8] disabled:opacity-50";

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="keep-together">
      <h2 className="mt-10 mb-0 border-b border-ink pb-2 font-serif text-[20px] leading-7 font-medium">{title}</h2>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-x-6 border-b border-rule py-3 sm:grid-cols-[148px_minmax(0,1fr)]">
      <dt className="font-sans text-[14px] leading-[22px] font-medium">{label}</dt>
      <dd className="m-0 font-serif text-[15px] leading-6 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/** A notice on the sheet: a rule in the concern colour and a square marker, so it survives greyscale. */
function Notice({ title, children, role }: { title: string; children?: ReactNode; role?: "alert" | "status" }) {
  return (
    <div role={role} className="mt-6 border-l-2 border-concern pl-4">
      <p className="m-0 flex items-baseline gap-2 font-sans text-[14px] leading-[22px] font-semibold text-concern">
        <i aria-hidden="true" className="size-2 shrink-0 translate-y-[-1px] bg-concern" />
        {title}
      </p>
      {children && <div className="mt-1 font-serif text-[15px] leading-6 text-ink [overflow-wrap:anywhere]">{children}</div>}
    </div>
  );
}

/**
 * Who is asking, beside the company's name: what the rooms service says it checked. Always that
 * service's statement; for a service this copy of Fledge does not know, it reads as its claim. No
 * concern colour, even unverified: most small companies are, and the answers stay equal.
 */
function WhoIsAsking({ descriptor, view }: { descriptor: ConsentDescriptor; view: RoomView }) {
  const shown = consentVerification(companyStatement(descriptor.company), {
    company: descriptor.company.name,
    service: descriptor.service.name,
    known: view.service?.keysPinned === true,
  });
  const verified = shown.highlight !== null;
  return (
    <section aria-label="Who is asking" className={cx("mt-5 max-w-[620px] border-l-2 pl-4", verified ? "border-ink" : "border-rule")}>
      <p className="m-0 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-sans text-[13px] leading-5 font-semibold text-ink">{shown.label}</span>
        {shown.highlight !== null &&
          (shown.label === "Domain checked" ? (
            <span className="font-mono text-[17px] leading-6 font-semibold text-ink [overflow-wrap:anywhere]">{shown.highlight}</span>
          ) : (
            // Who says so, in words: a service's name is not a code.
            <span className="font-serif text-[17px] leading-6 font-semibold text-ink [overflow-wrap:anywhere]">by {shown.highlight}</span>
          ))}
      </p>
      {shown.lines.map((line) => (
        <p key={line} className={cx("mt-1 mb-0 font-serif text-[15px] leading-6 [overflow-wrap:anywhere]", verified ? "text-ink" : "text-ink-2")}>
          {line}
        </p>
      ))}
    </section>
  );
}

function People({ descriptor, view }: { descriptor: ConsentDescriptor; view: RoomView }) {
  const connected = new Map((view.roster?.participants ?? []).map((entry) => [entry.id, entry.connected]));
  return (
    <table className="w-full border-collapse">
      <thead>
        <tr>
          <th scope="col" className="border-b border-rule py-2 pr-4 text-left font-sans text-[12px] leading-4 font-medium text-ink-3">
            Name
          </th>
          <th scope="col" className="w-[140px] border-b border-rule py-2 text-left font-sans text-[12px] leading-4 font-medium text-ink-3">
            Role
          </th>
        </tr>
      </thead>
      <tbody>
        {descriptor.participants.map((person) => {
          const self = person.id === view.participantId;
          return (
            <tr key={person.id}>
              <td className="border-b border-rule py-2 pr-4 align-top font-serif text-[15px] leading-6 [overflow-wrap:anywhere]">
                {person.displayName}
                {self && <span className="text-ink-2"> (you)</span>}
                {connected.get(person.id) === false && <span className="font-sans text-[12px] text-ink-3"> not connected now</span>}
              </td>
              <td className="border-b border-rule py-2 align-top font-sans text-[14px] leading-6 text-ink-2">{ROLE_LABELS[person.role]}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Terms({ descriptor, view }: { descriptor: ConsentDescriptor; view: RoomView }) {
  const company = descriptor.company.name;
  const task = descriptor.task;
  const policy = descriptor.agentPolicy;
  return (
    <>
      <Part title={`Who is in the room (${descriptor.participants.length})`}>
        <People descriptor={descriptor} view={view} />
        <p className="mt-2 mb-0 font-serif text-[14px] leading-[21px] text-ink-2">
          If someone joins later, Fledge shows you before they see anything. You can pause or leave at any time.
        </p>
      </Part>

      <Part title="What is shared">
        <dl className="m-0">
          <Row label="Your work">
            Every event of a new interview session, as it is recorded: your prompts, the agent's replies and tool output, file changes, and
            commands with their output. Secrets are removed and folder paths replaced first.
          </Row>
          <Row label="Your files">
            {descriptor.shared.workspaceFiles
              ? "Interviewers may open files in the interview folder, one at a time: only files git would track, no secret files, nothing over 1 MB. Each one they open is recorded and shown to you."
              : "Interviewers cannot open your files. They see only the events above."}
          </Row>
          <Row label="Never">Your other sessions, the terminal screen, keystrokes, your screen, your clipboard, and files outside the interview folder.</Row>
          <Row label="Pausing">
            Interviewers see nothing new while you pause, but pause is not off the record: what you do meanwhile is sent when you resume or when the
            interview ends.
          </Row>
          <Row label="Kept for">
            {company} keeps what you share for {plural(descriptor.retentionDays, "day")} after the interview. {descriptor.service.name} relays it
            to the people above and signs a receipt for each event.
          </Row>
        </dl>
      </Part>

      <Part title="The task">
        <p className="mt-4 mb-0 font-serif text-[17px] leading-[26px] font-medium [overflow-wrap:anywhere]">{task.title}</p>
        {task.summary !== null && task.summary.trim() !== "" && (
          <p className="mt-2 mb-0 max-w-[620px] font-serif text-[15px] leading-6 whitespace-pre-line [overflow-wrap:anywhere]">{task.summary}</p>
        )}
        <p className="mt-2 mb-0 font-mono text-[12px] leading-5 text-ink-2">
          {task.timeLimitMinutes === null ? "no time limit" : `${task.timeLimitMinutes} min time limit, shown to you but not enforced`}
        </p>
      </Part>

      <Part title="Rules for agents">
        <p className="mt-4 mb-0 max-w-[620px] font-serif text-[15px] leading-6 whitespace-pre-line [overflow-wrap:anywhere]">{policy.summary}</p>
        <p className="mt-2 mb-0 font-mono text-[12px] leading-5 text-ink-2 [overflow-wrap:anywhere]">
          {policy.allowed === null ? "any agent" : policy.allowed.length === 0 ? "no agents" : `allowed: ${policy.allowed.join(", ")}`}
        </p>
      </Part>

      <Part title="The rooms service">
        <dl className="m-0">
          <Row label="Name">{descriptor.service.name}</Row>
          <Row label="Address">
            <span className="font-mono text-[13px]">{descriptor.service.origin}</span>
            {view.service !== null && view.service.origin !== descriptor.service.origin && (
              <span className="font-sans text-[13px] text-ink-2"> (joined through {view.service.origin})</span>
            )}
          </Row>
          <Row label="Its keys">
            {view.service?.keysPinned
              ? "Built into this copy of Fledge."
              : "Not built into Fledge. Your report will say a service Fledge does not know signed it."}
          </Row>
        </dl>
      </Part>
    </>
  );
}

/**
 * The consent request as a typeset sheet: every field of the descriptor, what is shared and what
 * never is, every warning, and two answers of equal weight. A descriptor that changes while it is
 * on screen is shown with what changed; a refused one offers only leaving.
 */
export function ConsentSheet({
  view,
  now,
  busy,
  error,
  onConsent,
  onDecline,
  onLeave,
  initialScreen = initialConsentScreen,
}: {
  view: RoomView;
  now: number;
  busy: string | null;
  error: unknown;
  onConsent: (hash: string) => void;
  onDecline: () => void;
  onLeave: () => void;
  /** For tests: what the screen showed before this render. */
  initialScreen?: ConsentScreenState;
}) {
  const [screen, setScreen] = useState<ConsentScreenState>(initialScreen);
  const next = nextConsentScreen(screen, view.consent, Date.now());
  if (next !== screen) setScreen(next);
  const shown = next;

  // Agreeing waits a moment after a change, so a click aimed at the old request cannot land on the new one.
  const [, rerender] = useState(0);
  const holdUntil = shown.changedAt === null ? 0 : shown.changedAt + CHANGE_HOLD_MS;
  const holding = holdUntil > Date.now();
  useEffect(() => {
    if (!holding) return;
    const timer = setTimeout(() => rerender((value) => value + 1), holdUntil - Date.now() + 20);
    return () => clearTimeout(timer);
  }, [holding, holdUntil]);

  const consent = view.consent;
  const descriptor = shown.descriptor;
  const refused = consent?.refused ?? null;
  const company = descriptor?.company.name ?? view.company?.name ?? "The company";
  const change = shown.previous !== null && descriptor !== null ? descriptorChange(shown.previous, descriptor) : null;
  const mismatch = error instanceof ApiError && error.code === "room_consent_mismatch";

  return (
    <main className="min-h-0 flex-1 overflow-y-auto px-4 pt-6 pb-16">
      <article className="paper mx-auto max-w-[760px] bg-paper px-6 pt-10 pb-10 text-[14px] leading-[22px] text-ink sm:px-14">
        <p className="m-0 font-mono text-[12px] leading-5 text-ink-2">
          Interview request
          {consent !== null && ` · received ${formatTimeOfDay(consent.receivedAt)}`}
          {view.service !== null && ` · ${view.service.name ?? view.service.origin}`}
        </p>
        <h1 className="mt-4 mb-0 max-w-[620px] font-serif text-[28px] leading-9 font-medium tracking-[-0.01em] [overflow-wrap:anywhere]">
          {descriptor === null && refused === null ? `${company} let you in` : `${company} asks you to share this interview`}
        </h1>
        {descriptor !== null && <WhoIsAsking descriptor={descriptor} view={view} />}
        <p className="mt-3 mb-0 max-w-[620px] font-serif text-[16px] leading-[26px] text-ink-2">
          Nothing has been shared yet. Read what they ask for, then agree or decline. If you agree, Fledge starts a new session in a new folder and
          shares only that session.
        </p>

        {refused !== null && (
          <Notice title="Fledge cannot let you agree to this request" role="alert">
            <p className="m-0">{refused}</p>
            <p className="mt-1 mb-0 text-ink-2">You can only leave. Nothing has been shared.</p>
          </Notice>
        )}

        {change !== null && refused === null && (
          <Notice title="The request changed while you were reading it" role="alert">
            <p className="m-0">{describeChange(change)}</p>
            <p className="mt-1 mb-0 text-ink-2">Read it again before you answer. What you see below is the new request.</p>
          </Notice>
        )}

        {consent !== null &&
          consent.warnings.map((warning) => (
            <Notice key={warning} title="Before you decide">
              <p className="m-0">{warning}</p>
            </Notice>
          ))}

        {descriptor === null && refused === null && (
          <p role="status" className="mt-8 mb-0 font-serif text-[15px] leading-6 text-ink-2">
            Waiting for the room to send what it asks you to agree to…
          </p>
        )}

        {descriptor !== null && <Terms descriptor={descriptor} view={view} />}

        <section aria-label="Your answer" className="keep-together no-print mt-10 border-t border-ink pt-6">
          {error !== null && (
            <p role="alert" className="mt-0 mb-4 border-l-2 border-concern pl-3 font-sans text-[14px] leading-[22px] text-ink">
              {mismatch ? "The room sent a newer request before your answer reached it. Read the request above again." : errorMessage(error)}
            </p>
          )}
          {refused !== null ? (
            <div className="flex flex-wrap gap-3">
              <button type="button" className={answer} onClick={onLeave} disabled={busy !== null}>
                {busy === "leave" ? "Leaving…" : "Leave"}
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  className={answer}
                  onClick={() => shown.hash !== null && onConsent(shown.hash)}
                  disabled={busy !== null || descriptor === null || shown.hash === null || holding}
                >
                  {busy === "consent" ? "Starting…" : change !== null ? "Agree to the new request" : "Agree and start"}
                </button>
                <button type="button" className={answer} onClick={onDecline} disabled={busy !== null}>
                  {busy === "decline" ? "Declining…" : "Decline"}
                </button>
              </div>
              <p className="mt-3 mb-0 max-w-[620px] font-serif text-[14px] leading-[21px] text-ink-2">
                Agreeing starts the session and sharing. Declining ends the room for everyone, and nothing is shared.
              </p>
            </>
          )}
          <RoomProblems view={view} now={now} tone="paper" className={cx("mt-4")} />
        </section>
      </article>
    </main>
  );
}
