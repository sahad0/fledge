import { useEffect, useId, useState, type FormEvent } from "react";
import type { RoomView } from "@fledge/core";
import { Link, useNavigate } from "react-router";

import { ApiError, errorMessage } from "../../api/errors.ts";
import { Button } from "../../components/ui/Button.tsx";
import { InlineError } from "../../components/ui/States.tsx";
import { cleanServiceAddress, displayNameProblem, joinCodeProblem, normalizeJoinCode, roomActive } from "../../lib/room.ts";
import { useRoom } from "./RoomContext.tsx";

const field = "h-8 w-full rounded border border-line-2 bg-panel px-3 text-[13px] text-fg placeholder:text-fg-3 focus-visible:border-fg-3";

/** What went wrong with a join, in words for this form. */
export function joinErrorText(error: unknown, service: string): string {
  if (!(error instanceof ApiError)) return errorMessage(error);
  switch (error.code) {
    case "room_code_malformed":
    case "room_code_invalid":
      return error.message;
    case "room_service_missing":
      return "Enter the interview service's address. The interviewer can tell you what it is.";
    case "room_service_invalid":
      return "That address cannot be an interview service. It must start with https:// (http:// only on this computer) and have no path.";
    case "room_service_error":
      return `${error.message} Check the address, and that you are online.`;
    case "room_rate_limited": {
      const wait = (error.details as { retryAfterMs?: unknown } | undefined)?.retryAfterMs;
      const seconds = typeof wait === "number" ? Math.max(1, Math.ceil(wait / 1000)) : null;
      return seconds === null ? "Too many tries. Wait a little, then try again." : `Too many tries. Try again in ${seconds} s.`;
    }
    case "room_busy":
      return "You are already in an interview room. Return to it, or leave it first.";
    default:
      return errorMessage(error) || `Could not join through ${service}.`;
  }
}

/** One line for a room that is under way or just ended, with the way back to it. */
function CurrentRoom({ view }: { view: RoomView }) {
  const company = view.company?.name ?? view.service?.origin ?? "the interview";
  const state =
    view.phase === "ended"
      ? "has ended"
      : view.phase === "waiting"
        ? "is waiting for the interviewer to let you in"
        : view.phase === "consent"
          ? "is waiting for your answer"
          : view.phase === "live"
            ? "is live"
            : view.phase === "paused"
              ? "is live, sharing paused"
              : view.phase === "ending"
                ? "is ending"
                : "is connecting";
  const to = (view.phase === "live" || view.phase === "paused") && view.session !== null ? `/sessions/${encodeURIComponent(view.session.id)}` : "/interview";
  return (
    <div className="flex items-center justify-between gap-4 border-b border-line py-3">
      <p className="m-0 min-w-0">
        Your interview with <span className="font-medium">{company}</span> {state}.
      </p>
      <Link to={to} className="inline-flex h-7 shrink-0 items-center rounded border border-line-2 px-3 font-medium text-fg no-underline hover:bg-raised">
        {view.phase === "ended" ? "See how it ended" : "Return to it"}
      </Link>
    </div>
  );
}

/**
 * Join a live interview: the code (any case, dashes or not), the name the interviewer sees, and
 * the interview service's address. Nothing is contacted until Join.
 */
export function JoinInterview({ mock = false }: { mock?: boolean }) {
  const { view, act } = useRoom();
  const navigate = useNavigate();
  const ids = { code: useId(), name: useId(), service: useId(), error: useId() };
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [service, setService] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // The server's configured service fills the address until the candidate types their own.
  const address = service ?? view?.defaultService ?? "";
  useEffect(() => setError(null), [code, name, address]);

  if (view !== null && view.phase !== "idle" && !joining) {
    return (
      <section aria-labelledby="interview-heading" className="mt-10">
        <h2 id="interview-heading" className="m-0 border-b border-line pb-2 text-[13px] leading-5 font-semibold">
          Live interview
        </h2>
        <CurrentRoom view={view} />
      </section>
    );
  }

  const normalized = normalizeJoinCode(code);
  const problems = {
    code: code.trim() === "" ? "Enter the join code the interviewer gave you." : joinCodeProblem(code),
    name: displayNameProblem(name),
    service: cleanServiceAddress(address) === "" ? "Enter the interview service's address." : null,
  };
  const firstProblem = problems.code ?? problems.name ?? problems.service;

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (firstProblem !== null || joining || !normalized.ok) return;
    setJoining(true);
    setError(null);
    const origin = cleanServiceAddress(address);
    try {
      const next = await act((client) => client.joinRoom({ code: normalized.code, displayName: name.trim(), service: origin }));
      if (roomActive(next.phase) || next.phase === "ended") navigate("/interview");
    } catch (caught) {
      setError(joinErrorText(caught, origin));
      setJoining(false);
    }
  };

  const shownError = error !== null ? String(error) : touched ? firstProblem : null;

  return (
    <section aria-labelledby="interview-heading" className="mt-10">
      <h2 id="interview-heading" className="m-0 border-b border-line pb-2 text-[13px] leading-5 font-semibold">
        Join a live interview
      </h2>
      <form onSubmit={(event) => void onSubmit(event)} noValidate aria-label="Join a live interview" className="pt-3">
        <div className="grid grid-cols-1 gap-x-3 gap-y-3 sm:grid-cols-[minmax(0,148px)_minmax(0,1fr)_minmax(0,1.3fr)_auto] sm:items-end">
          <div className="min-w-0">
            <label htmlFor={ids.code} className="mb-1 block text-fg-2">
              Join code
            </label>
            <input
              id={ids.code}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder="FLG-7K2-QXM"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="characters"
              aria-invalid={touched && problems.code !== null}
              aria-describedby={shownError !== null ? ids.error : undefined}
              className={`${field} font-mono uppercase placeholder:normal-case`}
            />
          </div>
          <div className="min-w-0">
            <label htmlFor={ids.name} className="mb-1 block text-fg-2">
              Your name
            </label>
            <input
              id={ids.name}
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              autoComplete="name"
              aria-invalid={touched && problems.name !== null}
              className={field}
            />
          </div>
          <div className="min-w-0">
            <label htmlFor={ids.service} className="mb-1 block text-fg-2">
              Interview service
            </label>
            <input
              id={ids.service}
              value={address}
              onChange={(event) => setService(event.target.value)}
              placeholder="https://rooms.example.com"
              spellCheck={false}
              autoComplete="url"
              inputMode="url"
              aria-invalid={touched && problems.service !== null}
              className={`${field} font-mono`}
            />
          </div>
          <Button type="submit" disabled={joining} className="h-8 sm:justify-self-start">
            {joining ? "Joining…" : "Join"}
          </Button>
        </div>
        <div aria-live="polite">
          {shownError !== null ? (
            <InlineError className="mt-3">
              <span id={ids.error}>{shownError}</span>
            </InlineError>
          ) : normalized.ok && normalized.code !== code.trim() ? (
            <p className="mt-2 mb-0 font-mono text-[12px] text-fg-3">reads as {normalized.code}</p>
          ) : null}
        </div>
        <p className="mt-2 mb-0 max-w-[620px] text-[12px] leading-5 text-fg-3">
          Joining sends the service the code, your name and Fledge's version. Nothing from your sessions is shared until you have read and agreed
          to the interview's terms.
        </p>
        {mock && (
          <p className="mt-1 mb-0 text-[12px] text-fg-3">
            Sample data: any code joins (a company whose domain the service checked). FLG-000-000 does not exist, FLG-DEN-1ED is turned away,
            FLG-REF-VSE asks for terms Fledge refuses. The company: FLG-MAN-0A1 checked by hand, FLG-MAN-D0M by hand with a domain, FLG-NEW-C0D not
            verified, FLG-VER-CHG changes while you read, FLG-P1N-NED through a service Fledge knows. An address containing "offline" cannot be
            reached.
          </p>
        )}
      </form>
    </section>
  );
}
