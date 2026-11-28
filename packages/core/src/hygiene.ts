import type { EventData, Json } from "./events.ts";

/** Each text field keeps at most this many characters; the rest becomes a marker. */
export const MAX_TEXT_CHARS = 16 * 1024;

const REDACTED = "[REDACTED]";

// Obvious credentials only: false positives rewrite code the report may quote, so keep these narrow.
const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    "[REDACTED PRIVATE KEY]",
  ],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]{12,}=*/gi, `$1 ${REDACTED}`],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g, REDACTED],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{35}/g, REDACTED],
  [/\b[rsp]k_(?:live|test)_[A-Za-z0-9]{16,}/g, REDACTED],
  // KEY=value assignments whose value looks generated: long and containing a digit.
  [
    /\b([A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|password|passwd)["']?\s*[:=]\s*["']?)(?=[^\s"',;]*\d)[^\s"',;]{12,}/gi,
    `$1${REDACTED}`,
  ],
];

export const redactSecrets = (text: string): string =>
  SECRET_PATTERNS.reduce(
    (current, [pattern, replacement]) => current.replace(pattern, replacement),
    text,
  );

export const truncateText = (text: string, max: number = MAX_TEXT_CHARS): string =>
  text.length <= max ? text : `${text.slice(0, max)}\n[truncated ${text.length - max} chars]`;

const cleanText = (text: string) => truncateText(redactSecrets(text));

const sanitizeJson = (value: Json): Json => {
  if (typeof value === "string") return cleanText(value);
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(sanitizeJson);
  return Object.fromEntries(
    Object.entries(value).map(([key, member]) => [key, sanitizeJson(member)]),
  );
};

/** Redacts and truncates every string in an event's data. Runs before the event is hashed. */
export const sanitizeData = (data: EventData): EventData => sanitizeJson(data) as EventData;

/**
 * Turns an arbitrary tool payload into JSON. A payload whose JSON is longer than one text field
 * becomes its truncated JSON text, so a tool cannot flood the log with many small strings.
 */
export const boundedJson = (value: unknown): Json => {
  if (value === undefined) return null;
  let text: string;
  try {
    text = JSON.stringify(value) ?? "null";
  } catch {
    return truncateText(String(value));
  }
  return text.length > MAX_TEXT_CHARS ? truncateText(text) : (JSON.parse(text) as Json);
};
