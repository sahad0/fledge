// Pure helpers for the live interview room screens: what the candidate typed, what changed, and
// the plain words for each state. No React, so every rule here is tested in Node.
import type { ConsentDescriptor, Participant, RoomEndView, RoomFileViewView, RoomPhase, RoomView } from "@fledge/core";

import { verificationChange } from "./company.ts";
import { plural } from "./format.ts";

// ---------------------------------------------------------------------------------------------
// Join codes (docs/room-protocol.md 5.2). A copy of `normalizeJoinCode` in @fledge/core, so the UI
// bundle does not pull in the core's zod schemas; room.test.ts checks it against the shared vectors.

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const LOOK_ALIKES: Readonly<Record<string, string>> = { I: "1", L: "1", O: "0", U: "V" };
const SEPARATORS = new RegExp("[ \\t\\r\\n\\-_.\\u2010-\\u2015\\u2212]", "g");

export type JoinCodeResult = { readonly ok: true; readonly code: string } | { readonly ok: false; readonly reason: "length" | "prefix" | "character" };

export function normalizeJoinCode(input: string): JoinCodeResult {
  const cleaned = input
    .normalize("NFKC")
    .replace(/[a-z]/g, (char) => char.toUpperCase())
    .replace(SEPARATORS, "");
  const mapped = Array.from(cleaned, (char) => LOOK_ALIKES[char] ?? char);
  if (mapped.length === 9 && mapped.slice(0, 3).join("") !== "F1G") return { ok: false, reason: "prefix" };
  const body = mapped.length === 9 ? mapped.slice(3) : mapped;
  if (body.length !== 6) return { ok: false, reason: "length" };
  if (!body.every((char) => ALPHABET.includes(char))) return { ok: false, reason: "character" };
  return { ok: true, code: `FLG-${body.slice(0, 3).join("")}-${body.slice(3).join("")}` };
}

/** Why a typed code cannot be one, in words; null when it reads as a code. */
export function joinCodeProblem(input: string): string | null {
  const result = normalizeJoinCode(input);
  if (result.ok) return null;
  switch (result.reason) {
    case "length":
      return "A code has six letters or digits after FLG, like FLG-7K2-QXM.";
    case "prefix":
      return "A code starts with FLG, like FLG-7K2-QXM.";
    case "character":
      return "That code has a character codes never use. Check it with the interviewer.";
  }
}

// ---------------------------------------------------------------------------------------------
// The name and the service address

/** What the server accepts as a display name, after trimming what was typed at either end. */
export function displayNameProblem(typed: string): string | null {
  const name = typed.trim();
  if (name === "") return "Enter the name the interviewer will see.";
  if (name.length > 64) return "Keep the name to 64 characters or fewer.";
  // eslint-disable-next-line no-control-regex -- the server refuses control characters
  if (/[\x00-\x1f\x7f]/.test(name)) return "The name cannot contain control characters.";
  return null;
}

/**
 * The service address as an origin: trimmed, without a trailing slash, and `https://` added when
 * no scheme was typed. The server checks the rest (https, or http on a loopback host).
 */
export function cleanServiceAddress(typed: string): string {
  const trimmed = typed.trim().replace(/\/+$/, "");
  if (trimmed === "") return "";
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

// ---------------------------------------------------------------------------------------------
// Where each phase lives

/** Phases the room screens show on /interview; live and paused are shown in the workspace. */
export function roomRoute(view: Pick<RoomView, "phase" | "session">): string | null {
  if (view.phase === "idle") return null;
  if ((view.phase === "live" || view.phase === "paused") && view.session !== null) return `/sessions/${encodeURIComponent(view.session.id)}`;
  return "/interview";
}

/** A room that is under way: joined and not ended. */
export const roomActive = (phase: RoomPhase): boolean => phase !== "idle" && phase !== "ended";

export const ROLE_LABELS: Record<Participant["role"], string> = {
  candidate: "candidate",
  interviewer: "interviewer",
  observer: "observer",
};

/** "Dana Okafor, interviewer", or "you" for the candidate's own entry. */
export function personLabel(person: Participant, selfId: string | null): string {
  return person.id === selfId ? `${person.displayName} (you)` : `${person.displayName}, ${ROLE_LABELS[person.role]}`;
}

// ---------------------------------------------------------------------------------------------
// Consent

export interface DescriptorChange {
  readonly joined: ReadonlyArray<Participant>;
  readonly left: ReadonlyArray<Participant>;
  /** Plain names of the other parts that changed, such as "whether files are shared". */
  readonly other: ReadonlyArray<string>;
  /** What the service now says about the company, when that changed; shown like a roster change. */
  readonly verification: string | null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What differs between the descriptor the candidate was reading and the one that replaced it. */
export function descriptorChange(before: ConsentDescriptor, after: ConsentDescriptor): DescriptorChange {
  const ids = (list: ReadonlyArray<Participant>) => new Set(list.map((person) => person.id));
  const was = ids(before.participants);
  const now = ids(after.participants);
  const other: string[] = [];
  if (before.company.name !== after.company.name) other.push("the company's name");
  const verification = verificationChange(before.company, after.company);
  if (!same(before.service, after.service)) other.push("the rooms service");
  if (!same(before.shared, after.shared)) other.push("whether interviewers may open files");
  if (before.retentionDays !== after.retentionDays) other.push("how long the company keeps the data");
  if (!same(before.task, after.task)) other.push("the task");
  if (!same(before.agentPolicy, after.agentPolicy)) other.push("the rules for agents");
  // Same people, but a new name or role for one of them.
  const renamed = after.participants.some((person) => {
    const earlier = before.participants.find((candidate) => candidate.id === person.id);
    return earlier !== undefined && !same(earlier, person);
  });
  if (renamed) other.push("someone's name or role");
  return {
    joined: after.participants.filter((person) => !was.has(person.id)),
    left: before.participants.filter((person) => !now.has(person.id)),
    other,
    verification,
  };
}

/** The change as one or two short sentences. */
export function describeChange(change: DescriptorChange): string {
  const parts: string[] = [];
  const names = (list: ReadonlyArray<Participant>) => list.map((person) => `${person.displayName} (${ROLE_LABELS[person.role]})`).join(", ");
  if (change.joined.length > 0) parts.push(`${names(change.joined)} joined.`);
  if (change.left.length > 0) parts.push(`${names(change.left)} left.`);
  if (change.verification !== null) parts.push(change.verification);
  if (change.other.length > 0) parts.push(`Changed: ${change.other.join(", ")}.`);
  return parts.length === 0 ? "The request was issued again." : parts.join(" ");
}

/**
 * The consent screen's memory: which descriptor the candidate has on screen, and the one it
 * replaced, so a change is shown and agreeing is held back a moment after it.
 */
export interface ConsentScreenState {
  readonly hash: string | null;
  readonly descriptor: ConsentDescriptor | null;
  readonly previous: ConsentDescriptor | null;
  /** When the newest change arrived (ms), to hold the agree button briefly; null when none. */
  readonly changedAt: number | null;
}

export const initialConsentScreen: ConsentScreenState = { hash: null, descriptor: null, previous: null, changedAt: null };

/** Folds the room's current consent into what the screen shows. */
export function nextConsentScreen(state: ConsentScreenState, consent: RoomView["consent"], now: number): ConsentScreenState {
  const hash = consent?.descriptorHash ?? null;
  const descriptor = consent?.descriptor ?? null;
  if (hash === state.hash) return state;
  if (state.descriptor === null || descriptor === null) return { hash, descriptor, previous: null, changedAt: null };
  return { hash, descriptor, previous: state.descriptor, changedAt: now };
}

/** After a change, agreeing waits this long so a click aimed at the old request cannot land on the new one. */
export const CHANGE_HOLD_MS = 1500;

// ---------------------------------------------------------------------------------------------
// While live

/** The interviewer's countdown, or nothing. It is information only. */
export function timerText(endsAt: string | null, now: number): { text: string; over: boolean } | null {
  if (endsAt === null) return null;
  const end = Date.parse(endsAt);
  if (!Number.isFinite(end)) return null;
  const remaining = end - now;
  const seconds = Math.ceil(Math.abs(remaining) / 1000);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, "0");
  const clock = h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  return remaining >= 0 ? { text: `${clock} left`, over: false } : { text: `${clock} over`, over: true };
}

/** What the connection to the rooms service is doing, in plain words; null when all is well. */
export function connectionText(view: Pick<RoomView, "connection" | "phase" | "session">, now: number): { text: string; tone: "warn" | "quiet" } | null {
  const { status, nextAttemptAt, attempt } = view.connection;
  if (status === "reconnecting") {
    const wait = nextAttemptAt === null ? null : Math.max(0, Math.ceil((Date.parse(nextAttemptAt) - now) / 1000));
    const when = wait === null || wait === 0 ? "now" : `in ${wait} s`;
    const work =
      view.session !== null && (view.phase === "live" || view.phase === "paused" || view.phase === "ending")
        ? " Your work is still recorded here and is sent when the connection is back; it will arrive late."
        : "";
    return { text: `Connection to the room lost. Trying again ${when}${attempt > 1 ? ` (attempt ${attempt})` : ""}.${work}`, tone: "warn" };
  }
  if (status === "connecting" && view.phase !== "joining" && view.phase !== "connecting") return { text: "Connecting to the room…", tone: "quiet" };
  if (status === "closed" && view.phase !== "ended") return { text: "The connection to the room is closed.", tone: "warn" };
  return null;
}

const FILE_STATUS: Record<string, string> = {
  ok: "shown",
  not_found: "not found, nothing sent",
  not_shared: "not shared, nothing sent",
  secret: "secret file, nothing sent",
  too_large: "over 1 MB, nothing sent",
  binary: "binary, nothing sent",
  paused: "paused, nothing sent",
  disabled: "files are not shared, nothing sent",
};

export const fileViewStatus = (status: string): string => FILE_STATUS[status] ?? `${status}, nothing sent`;

/** "Dana Okafor opened src/cart.js" or "… listed your files". */
export function fileViewText(view: RoomFileViewView): string {
  return view.view === "tree" ? `${view.by.displayName} listed your files` : `${view.by.displayName} opened ${view.path ?? "a file"}`;
}

/** Something new in the room the candidate should notice once. */
export interface RoomNotice {
  readonly key: string;
  readonly kind: "joined" | "left" | "question" | "snippet" | "file";
  readonly text: string;
  readonly at: string;
}

/** Every notice-worthy thing in the view, oldest first. */
export function roomNotices(view: Pick<RoomView, "rosterChanges" | "questions" | "snippets" | "fileViews">): RoomNotice[] {
  const notices: RoomNotice[] = [
    ...view.rosterChanges.map((change) => ({
      key: `roster:${change.rosterVersion}:${change.change}:${change.participant.id}`,
      kind: change.change,
      text: `${change.participant.displayName} (${ROLE_LABELS[change.participant.role]}) ${change.change === "joined" ? "joined the room" : "left the room"}`,
      at: change.at,
    })),
    ...view.questions.map((question) => ({ key: `question:${question.messageId}`, kind: "question" as const, text: `Question from ${question.from.displayName}`, at: question.sentAt })),
    ...view.snippets.map((snippet) => ({ key: `snippet:${snippet.messageId}`, kind: "snippet" as const, text: `Snippet from ${snippet.from.displayName}`, at: snippet.sentAt })),
    ...view.fileViews.map((file, index) => ({ key: `file:${file.seq ?? `i${index}`}:${file.at}`, kind: "file" as const, text: fileViewText(file), at: file.at })),
  ];
  return notices.sort((a, b) => a.at.localeCompare(b.at));
}

// ---------------------------------------------------------------------------------------------
// The end

export const END_TITLES: Record<RoomEndView["reason"], string> = {
  interviewer_ended: "The interviewer ended the interview",
  candidate_left: "You left the interview",
  expired: "The interview expired",
  service_ended: "The rooms service ended the interview",
  denied: "You were not let in",
  declined: "You declined",
  left_waiting: "You left the waiting room",
  stopped: "Witnessing stopped",
  lost: "The room closed the connection",
};

export interface EndFacts {
  readonly title: string;
  /** What was shared, in one sentence. */
  readonly shared: string;
  /** Whether a certificate came and what that means for the report; null when nothing was shared. */
  readonly certificate: string | null;
}

export function endFacts(view: Pick<RoomView, "ended" | "witness" | "session">): EndFacts {
  const reason = view.ended?.reason ?? "lost";
  const title = END_TITLES[reason];
  if (view.session === null || view.witness === null) {
    return { title, shared: "Nothing from your sessions was shared.", certificate: null };
  }
  const sent = view.witness.sentThroughSeq;
  const shared = sent === null ? "Nothing from the interview session reached the room." : `The room received the interview session up to event ${sent}.`;
  const certificate = view.witness.certificate;
  if (certificate === null) return { title, shared, certificate: "None came. The report counts as self-recorded." };
  if (certificate.status === "broken") return { title, shared, certificate: "Witnessing broke. The report counts as self-recorded." };
  return { title, shared, certificate: `Received, for ${plural(certificate.eventCount, "event")}.` };
}

/**
 * How many whole names fit in `available` pixels, given each name's width, the gap between items
 * and the width of the "and N more" label for N hidden. Never cuts a name: if even the first one
 * does not fit beside the label, none is shown.
 */
export function fitCount(widths: ReadonlyArray<number>, available: number, gap: number, moreWidth: (hidden: number) => number): number {
  for (let shown = widths.length; shown >= 0; shown -= 1) {
    const names = widths.slice(0, shown).reduce((sum, width) => sum + width, 0) + gap * Math.max(0, shown - 1);
    const hidden = widths.length - shown;
    const total = hidden === 0 ? names : names + (shown > 0 ? gap : 0) + moreWidth(hidden);
    if (total <= available) return shown;
  }
  return 0;
}
