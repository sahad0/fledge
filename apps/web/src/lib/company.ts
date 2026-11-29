// Who is asking: what the rooms service says it checked about the company (docs/room-protocol.md
// 8.1). It is always the service's statement, worth what the candidate's trust in that service is
// worth, and never Fledge vouching. Pure helpers, so every wording is tested in Node.

/** The statement as the screens use it. `not-stated`: a log recorded before the field existed. */
export type CompanyStatement =
  | { readonly kind: "not-stated" }
  | { readonly kind: "unverified" }
  | { readonly kind: "dns"; readonly domain: string; readonly verifiedAt: string }
  | { readonly kind: "manual"; readonly domain: string | null; readonly verifiedAt: string };

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/**
 * Reads `company.verification` from a descriptor's company, live or recorded. Anything that is not
 * one of the shapes a service may send (a missing field in an old log, or something malformed in
 * a log) is "not stated": never shown as a verification, and never as "unverified" either.
 */
export function companyStatement(company: unknown): CompanyStatement {
  const verification = record(record(company)?.verification);
  if (verification === null) return { kind: "not-stated" };
  if (verification.status === "unverified") return { kind: "unverified" };
  if (verification.status !== "verified" || typeof verification.verifiedAt !== "string") return { kind: "not-stated" };
  const domain = typeof verification.domain === "string" ? verification.domain : null;
  if (verification.method === "dns" && domain !== null) return { kind: "dns", domain, verifiedAt: verification.verifiedAt };
  if (verification.method === "manual" && (domain !== null || verification.domain === null)) return { kind: "manual", domain, verifiedAt: verification.verifiedAt };
  return { kind: "not-stated" };
}

/** "15 Oct 2026", in UTC so every viewer reads the same day. */
export function verifiedDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** The words after the company's name in the log, the feed and the report: "(domain x verified by S)". */
export function verificationSuffix(statement: CompanyStatement, service: string): string {
  switch (statement.kind) {
    case "dns":
      return `(domain ${statement.domain} verified by ${service})`;
    case "manual":
      return statement.domain === null ? `(verified by hand by ${service})` : `(verified by hand by ${service}, domain ${statement.domain})`;
    case "unverified":
      return "(not verified)";
    case "not-stated":
      return "(no verification recorded)";
  }
}

/** A few words for one statement, for describing a change. */
function shortly(statement: CompanyStatement): string {
  switch (statement.kind) {
    case "dns":
      return `domain ${statement.domain} checked`;
    case "manual":
      return statement.domain === null ? "checked by hand" : `checked by hand, domain ${statement.domain}`;
    case "unverified":
      return "not verified";
    case "not-stated":
      return "not stated";
  }
}

/** What the consent sheet shows beside the company's name: a label, the thing to look at, and plain sentences. */
export interface ShownVerification {
  readonly label: "Domain checked" | "Checked by hand" | "Not verified" | "Not stated";
  /** Shown prominently: the domain for DNS, who says so for a check by hand; null otherwise. */
  readonly highlight: string | null;
  readonly lines: ReadonlyArray<string>;
}

/**
 * The statement in plain words for the consent sheet. `known`: this copy of Fledge has the
 * service's keys built in. For a service it does not know, the statement is that service's claim
 * and reads that way.
 */
export function consentVerification(statement: CompanyStatement, context: { company: string; service: string; known: boolean }): ShownVerification {
  const { company, service, known } = context;
  const who = known ? service : `${service}, a rooms service this copy of Fledge does not know,`;
  const claimOnly = known ? null : "This is that service's claim; Fledge has not checked it.";
  const ownWording = `"${company}" is the company's own wording: the check is of the domain, not of the name.`;
  const lines = (...parts: Array<string | null>) => parts.filter((part): part is string => part !== null);
  switch (statement.kind) {
    case "dns":
      return {
        label: "Domain checked",
        highlight: statement.domain,
        lines: lines(
          known
            ? `${service} checked that this company controls ${statement.domain}, on ${verifiedDate(statement.verifiedAt)}.`
            : `${who} says it checked that this company controls ${statement.domain}, on ${verifiedDate(statement.verifiedAt)}.`,
          claimOnly,
          ownWording,
        ),
      };
    case "manual":
      return {
        label: "Checked by hand",
        highlight: service,
        lines: lines(
          `${who} says its staff checked this company by hand on ${verifiedDate(statement.verifiedAt)}${statement.domain === null ? "" : `, including the domain ${statement.domain}`}. Fledge cannot see how they checked.`,
          claimOnly,
          `"${company}" is the company's own wording.`,
        ),
      };
    case "unverified":
      return {
        label: "Not verified",
        highlight: null,
        lines: lines(
          `Nobody has checked who this company is. The name is what they typed when they signed up with ${known ? service : `${service}, a rooms service this copy of Fledge does not know`}.`,
          "That is common for a small company. If you were not expecting this interview, check with the person who sent you the code before you agree.",
        ),
      };
    case "not-stated":
      return { label: "Not stated", highlight: null, lines: ["The request says nothing about whether anyone checked who this company is."] };
  }
}

/** A changed verification between two requests, as a sentence; null when it did not change. */
export function verificationChange(before: unknown, after: unknown): string | null {
  const was = companyStatement(before);
  const now = companyStatement(after);
  if (JSON.stringify(was) === JSON.stringify(now)) return null;
  return `The company's verification changed: it was ${shortly(was)}; now it is ${shortly(now)}.`;
}
