// The rules for what the Fledge window may load and open. Kept free of Electron so they can be
// tested on their own; main.ts wires them to the window's events.

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** True for a page of the local Fledge server, the only thing the window may show. */
export function isAppUrl(url: string, origin: string): boolean {
  return parse(url)?.origin === origin;
}

/**
 * A link to hand to the system browser: http(s) only, and never the local server itself (the
 * browser would get no token, and nothing else should be steered at it).
 */
export function externalUrl(url: string, origin: string): string | null {
  const parsed = parse(url);
  if (parsed === null || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null;
  if (parsed.origin === origin) return null;
  return parsed.href;
}

const IN_MEMORY_SCHEMES = new Set(["data:", "blob:", "devtools:", "about:"]);

/**
 * Network requests the window may make: the local server over HTTP and WebSocket, plus data:,
 * blob: and the developer tools' own pages, which never leave the process. Every other host and
 * scheme (file: included) is blocked, so the window never loads remote content.
 */
export function isAllowedRequest(url: string, origin: string): boolean {
  const parsed = parse(url);
  if (parsed === null) return false;
  const app = new URL(origin);
  switch (parsed.protocol) {
    case "http:":
    case "https:":
      return parsed.origin === origin;
    case "ws:":
    case "wss:":
      return parsed.protocol === "ws:" && parsed.host === app.host;
    default:
      return IN_MEMORY_SCHEMES.has(parsed.protocol);
  }
}
