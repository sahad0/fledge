import type { EventData, Json } from "./events.ts";

export const WORKSPACE_PLACEHOLDER = "<workspace>";

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const trimSlashes = (path: string) => path.replace(/[\\/]+$/, "");
const isWindowsPath = (path: string) => /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");

/** Too short to replace safely: a drive or filesystem root would rewrite every path. */
const tooBroad = (path: string) => trimSlashes(path).replace(/^[A-Za-z]:/, "").length < 2;

interface Replacement {
  readonly pattern: RegExp;
  readonly replacement: string;
}

/** One pattern per way a folder can be written: either slash style, and backslashes JSON-escaped. */
function replacementsFor(folder: string, replacement: string): Replacement[] {
  const base = trimSlashes(folder);
  if (base === "" || tooBroad(base)) return [];
  const windows = isWindowsPath(base);
  const forms = new Set([base, base.replaceAll("\\", "/")]);
  if (windows) {
    forms.add(base.replaceAll("/", "\\"));
    forms.add(base.replaceAll("/", "\\").replaceAll("\\", "\\\\"));
  }
  // Longest first, so the JSON-escaped form is not half-replaced by the plain one.
  return [...forms]
    .sort((a, b) => b.length - a.length)
    .map((form) => ({
      // Not followed by a name character: C:\work\cart must not match C:\work\cart2 or
      // C:\work\cart.old, but a sentence may end right after it.
      pattern: new RegExp(`${escapeRegExp(form)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9_-])`, windows ? "gi" : "g"),
      replacement,
    }));
}

/**
 * Replaces the absolute workspace path with `<workspace>` and the home folder with `~` in text,
 * and turns a text that is exactly a path inside the workspace into a workspace-relative path with
 * forward slashes. Windows paths match in any letter case, as the file system does.
 */
export function pathScrubber(workspaceRoot: string, home: string | null): (text: string) => string {
  const root = trimSlashes(workspaceRoot);
  const windows = isWindowsPath(root);
  const workspace = replacementsFor(root, WORKSPACE_PLACEHOLDER);
  const homeFolder = home === null ? [] : replacementsFor(home, "~");
  // The root, any slash between its segments, then one more slash and a rest with no spaces, so
  // only a bare path (not a sentence that starts with one) is made relative.
  const anySlash = String.raw`[\\/]`;
  const segments = root.split(/[\\/]/).map(escapeRegExp).join(anySlash);
  const inside =
    root === "" || tooBroad(root)
      ? null
      : new RegExp(`^${segments}${anySlash}([^\\s"'<>|*?]+)$`, windows ? "i" : "");
  return (text: string) => {
    const match = inside?.exec(text);
    if (match !== null && match !== undefined && !/(^|[\\/])\.\.([\\/]|$)/.test(match[1]!)) {
      return match[1]!.replaceAll("\\", "/");
    }
    let result = text;
    for (const { pattern, replacement } of [...workspace, ...homeFolder]) {
      result = result.replace(pattern, replacement);
    }
    return result;
  };
}

const scrubJson = (value: Json, scrub: (text: string) => string): Json => {
  if (typeof value === "string") return scrub(value);
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => scrubJson(item, scrub));
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, scrubJson(member, scrub)]));
};

/** `pathScrubber` over every string in an event's data. Runs before the event is hashed. */
export const scrubPaths = (data: EventData, workspaceRoot: string, home: string | null): EventData =>
  scrubJson(data, pathScrubber(workspaceRoot, home)) as EventData;

/**
 * File names that mark a file as holding secrets. Fledge keeps only a hash of such files, never
 * their content, so a change is detected but no diff of it is stored.
 */
export function isSecretPath(path: string): boolean {
  const name = (path.split(/[\\/]/).pop() ?? "").toLowerCase();
  return (
    name === ".env" ||
    name.startsWith(".env.") ||
    /\.(pem|key|p12|pfx|keystore)$/.test(name) ||
    name.startsWith("id_rsa") ||
    name.startsWith("id_ed25519") ||
    name.startsWith("credentials") ||
    name.startsWith("secrets.")
  );
}
