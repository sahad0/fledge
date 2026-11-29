// The consent descriptor: everything the candidate is asked to agree to before any event leaves
// their machine. The app shows it, and consents with the sha256 of its canonical JSON, so the
// service can tell the candidate saw exactly this descriptor.
import { z } from "zod";

import { canonicalJson } from "../canonicalJson.ts";
import { sha256HexAsync } from "./crypto.ts";

export const PARTICIPANT_ROLES = ["candidate", "interviewer", "observer"] as const;
export const ParticipantRole = z.enum(PARTICIPANT_ROLES);
export type ParticipantRole = z.infer<typeof ParticipantRole>;

/** Opaque ids the service assigns: 1 to 64 of A-Z a-z 0-9 _ -. */
export const RoomId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/**
 * 1 to 64 UTF-16 code units, no control characters, no space at either end. Checked, never
 * trimmed: a value that changed on parsing would hash differently from what the sender hashed.
 */
export const DisplayName = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[^\x00-\x1f\x7f ](?:[^\x00-\x1f\x7f]*[^\x00-\x1f\x7f ])?$/);

/** UTC with milliseconds, exactly as JavaScript's `toISOString` writes it. */
export const IsoTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

export const Participant = z.strictObject({
  id: RoomId,
  role: ParticipantRole,
  displayName: DisplayName,
});
export type Participant = z.infer<typeof Participant>;

export const CONSENT_KIND = "fledge.consent";

/**
 * A DNS hostname as the verification names it: lower-case ASCII (an internationalised name in its
 * punycode `xn--` form), at most 253 characters, at least two labels of 1 to 63 letters, digits
 * and hyphens that neither start nor end with a hyphen, and a last label that is not all digits
 * (so an IP address is never a domain here). No trailing dot.
 */
export const VerifiedDomain = z
  .string()
  .min(1)
  .max(253)
  .refine(
    (domain) =>
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain) &&
      domain.split(".").every((label) => label.length <= 63 && !label.startsWith("-") && !label.endsWith("-")) &&
      !/^\d+$/.test(domain.split(".").at(-1)!),
    "not a lower-case ASCII domain name",
  );

/**
 * What the rooms service states about who the company is. It is the service's statement, worth as
 * much as the candidate's trust in that service. `dns`: the company showed it controlled `domain`
 * (a DNS TXT record) at `verifiedAt`; that says nothing about whether `name` is its legal name.
 * `manual`: the service's operator says it checked the company by hand; `domain` is the domain
 * they checked, or null.
 */
export const CompanyVerification = z
  .discriminatedUnion("status", [
    z.strictObject({ status: z.literal("unverified") }),
    z.strictObject({
      status: z.literal("verified"),
      method: z.enum(["dns", "manual"]),
      domain: VerifiedDomain.nullable(),
      verifiedAt: IsoTime,
    }),
  ])
  .refine((verification) => verification.status !== "verified" || verification.method !== "dns" || verification.domain !== null, {
    message: "a DNS verification names its domain",
    path: ["domain"],
  });
export type CompanyVerification = z.infer<typeof CompanyVerification>;

/**
 * Strict: a descriptor with a field this app does not know is refused, because the app could not
 * show it to the candidate.
 */
export const ConsentDescriptor = z.strictObject({
  v: z.literal(1),
  kind: z.literal(CONSENT_KIND),
  interviewId: RoomId,
  /** The rooms service, and the witness keys it will sign with. */
  service: z.strictObject({
    name: z.string().min(1).max(100),
    origin: z.string().regex(/^https:\/\/[^\s/]+$/),
    witnessKeyIds: z.array(z.string().regex(/^[0-9a-f]{16}$/)).min(1).max(8),
  }),
  /** `name` is what the company typed; `verification` is what the rooms service says it checked. */
  company: z.strictObject({ name: z.string().min(1).max(200), verification: CompanyVerification }),
  /** Everyone in the room when consent is asked, the candidate included. */
  participants: z.array(Participant).min(1).max(50),
  /**
   * What leaves the machine. `events` is always true in v1: the recorded event log. Workspace files
   * are shared only when the interviewer asks for one, and only if `workspaceFiles` is true. Raw
   * terminal bytes and the screen are never shared and have no switch.
   */
  shared: z.strictObject({ events: z.literal(true), workspaceFiles: z.boolean() }),
  /** How long the company keeps the shared data after the interview ends. */
  retentionDays: z.number().int().min(1).max(3650),
  task: z.strictObject({
    title: z.string().min(1).max(200),
    summary: z.string().max(4000).nullable(),
    timeLimitMinutes: z.number().int().min(1).max(1440).nullable(),
  }),
  agentPolicy: z.strictObject({
    /** Plain words shown to the candidate, such as "Any agent you use at work". */
    summary: z.string().min(1).max(1000),
    /** Agent tool names allowed; null when any is. */
    allowed: z.array(z.string().min(1).max(64)).max(32).nullable(),
  }),
  issuedAt: IsoTime,
});
export type ConsentDescriptor = z.infer<typeof ConsentDescriptor>;

/**
 * A descriptor as an already-recorded `room.joined` may hold it. Logs recorded before
 * `company.verification` existed lack it; such a descriptor still verifies against its hash (the
 * hash covers exactly what was recorded) and shows as "not stated", never as "unverified". The
 * service may send only the strict `ConsentDescriptor`.
 */
export const RecordedConsentDescriptor = ConsentDescriptor.extend({
  company: z.strictObject({ name: z.string().min(1).max(200), verification: CompanyVerification.optional() }),
});
export type RecordedConsentDescriptor = z.infer<typeof RecordedConsentDescriptor>;

/** sha256 hex of the descriptor's canonical JSON: what `consent.give` carries. */
export const hashConsent = (descriptor: ConsentDescriptor | RecordedConsentDescriptor): Promise<string> =>
  sha256HexAsync(canonicalJson(descriptor));

/** What changed in the roster between the descriptor the candidate agreed to and now. */
export function rosterChanges(
  agreed: ReadonlyArray<Participant>,
  now: ReadonlyArray<Participant>,
): { readonly joined: Participant[]; readonly left: Participant[] } {
  const ids = (list: ReadonlyArray<Participant>) => new Set(list.map((participant) => participant.id));
  const before = ids(agreed);
  const after = ids(now);
  return {
    joined: now.filter((participant) => !before.has(participant.id)),
    left: agreed.filter((participant) => !after.has(participant.id)),
  };
}
