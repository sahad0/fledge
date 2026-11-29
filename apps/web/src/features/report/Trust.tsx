import type { ReportTrust } from "@fledge/core";

import { trustTitle, witnessCheck } from "../../lib/report.ts";

/**
 * How far the log can be trusted: the level, who signed it, the reasons and the caveats, as the
 * server wrote them. A witnessed log says what witnessing does not show, so it never reads as
 * more certain than it is; a self-recorded one reads as it always has.
 */
export function TrustSection({ trust }: { trust: ReportTrust }) {
  const signed = trust.signedBy;
  const check = witnessCheck(trust);
  return (
    <section className="keep-together" aria-labelledby="trust-heading">
      <h2 id="trust-heading" className="mt-12 mb-0 border-b border-ink pb-2 font-serif text-[20px] leading-7 font-medium">
        How this was recorded
      </h2>
      <p className="mt-4 mb-0 font-sans text-[15px] leading-6 font-semibold [overflow-wrap:anywhere]">{trustTitle(trust)}</p>
      {signed !== null && (
        <p className="mt-1 mb-0 font-mono text-[12px] leading-5 text-ink-2 [overflow-wrap:anywhere]">
          signed by {signed.service} · {signed.pinned ? "keys built into Fledge" : `keys fetched from ${signed.origin ?? "the service"}, not built into Fledge`}
        </p>
      )}
      {check === "unchecked" && (
        // Not a failed check: this copy of Fledge has no key for the service. Plain, not a warning.
        <p className="mt-2 mb-0 font-sans text-[14px] leading-[22px] font-medium text-ink-2">
          Witness not checked here: this copy of Fledge does not know the service that signed it. The log itself is intact.
        </p>
      )}
      {check === "failed" && trust.failure !== null && (
        <p className="mt-2 mb-0 flex items-baseline gap-2 font-sans text-[14px] leading-[22px] font-semibold text-concern">
          <i aria-hidden="true" className="size-2 shrink-0 translate-y-[-1px] bg-concern" />
          <span>
            <span className="sr-only">Warning: </span>
            The witness check failed{trust.failure.seq === null ? "" : ` at event ${trust.failure.seq}`} ({trust.failure.code}).
          </span>
        </p>
      )}
      {trust.reasons.map((reason) => (
        <p key={reason} className="mt-2 mb-0 max-w-[680px] font-serif text-[15px] leading-6 [overflow-wrap:anywhere]">
          {reason}
        </p>
      ))}
      {trust.caveats.length > 0 && (
        <>
          <h3 className="mt-4 mb-0 font-sans text-[14px] leading-[22px] font-medium">Caveats</h3>
          <ul className="mt-1 mb-0 max-w-[680px] list-disc pl-5 font-serif text-[14px] leading-[21px]">
            {trust.caveats.map((caveat) => (
              <li key={caveat} className="mt-1 [overflow-wrap:anywhere]">
                {caveat}
              </li>
            ))}
          </ul>
        </>
      )}
      {trust.level !== "self-recorded" && (
        <p className="mt-3 mb-0 max-w-[680px] font-serif text-[14px] leading-[21px] text-ink-2 italic">
          Witnessing shows when each event reached the service and that none changed since. It does not show the work was done as it appears:
          every event was produced on the candidate's machine.
        </p>
      )}
    </section>
  );
}
