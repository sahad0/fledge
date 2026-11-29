// The consent descriptor is stored in the candidate's log (in `room.joined`), and every event
// passes through secret redaction, the 16 KB text cut and path scrubbing before it is hashed. A
// descriptor those would change could not be recorded as it was hashed, so the app refuses it, and
// the service can refuse to create such an interview in the first place.
import type { EventData, Json } from "../events.ts";
import { sanitizeData } from "../hygiene.ts";
import { scrubPaths } from "../paths.ts";

export interface SanitizingCheck {
  /** True when sanitising leaves every value exactly as it was. */
  readonly ok: boolean;
  /** Dotted paths of the values sanitising would change, such as `task.summary` or `participants.1.displayName`. */
  readonly changed: ReadonlyArray<string>;
}

/** The machine-specific half of sanitising; the service cannot know it, the app can. */
export interface PathScrubbing {
  readonly workspaceRoot: string;
  readonly home: string | null;
}

function differences(before: Json, after: Json, path: string, out: string[]): void {
  if (typeof before !== "object" || before === null || typeof after !== "object" || after === null) {
    if (before !== after) out.push(path);
    return;
  }
  if (Array.isArray(before) !== Array.isArray(after)) {
    out.push(path);
    return;
  }
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const b = (before as Record<string, Json>)[key];
    const a = (after as Record<string, Json>)[key];
    const next = path === "" ? key : `${path}.${key}`;
    if (b === undefined || a === undefined) out.push(next);
    else differences(b, a, next, out);
  }
}

/**
 * Whether a consent descriptor comes out of event sanitising unchanged: secret redaction and the
 * 16 KB text cut always, path scrubbing when `paths` is given (the app knows its workspace and home
 * folder; the service does not). Values only: keys are never rewritten.
 */
export function checkDescriptorSanitizing(descriptor: unknown, paths?: PathScrubbing): SanitizingCheck {
  const data = JSON.parse(JSON.stringify(descriptor ?? null)) as Json;
  if (typeof data !== "object" || data === null || Array.isArray(data)) return { ok: false, changed: [""] };
  const scrubbed = paths === undefined ? (data as EventData) : scrubPaths(data as EventData, paths.workspaceRoot, paths.home);
  const sanitized = sanitizeData(scrubbed);
  const changed: string[] = [];
  differences(data, sanitized, "", changed);
  return { ok: changed.length === 0, changed };
}
