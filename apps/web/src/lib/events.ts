import type { Json } from "@fledge/core";

// Event data is loose JSON from many writers, so every read tolerates missing or mistyped fields.

const record = (value: Json | undefined): { readonly [key: string]: Json | undefined } | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;

/** The most telling field of a tool call's input: a command, a path, or a search pattern. */
export function toolInputHint(input: Json | undefined): string | null {
  if (typeof input === "string") return input;
  const data = record(input);
  if (data === null) return null;
  for (const key of ["command", "file_path", "path", "pattern", "query", "url", "description", "prompt"]) {
    const value = data[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return null;
}

export function testCounts(passed: number | null, failed: number | null): string {
  if (passed === null && failed === null) return "";
  return `${passed ?? 0} passed, ${failed ?? 0} failed`;
}
