// Where the app may connect for a room. TLS everywhere, except a service running on this very
// machine for local development, which may use plain http:// and ws:// on a loopback host.

/** Host names that always mean this machine. Anything else needs TLS. */
export const LOOPBACK_HOSTS: ReadonlyArray<string> = ["localhost", "127.0.0.1", "[::1]"];

const parse = (text: string): URL | null => {
  try {
    return new URL(text);
  } catch {
    return null;
  }
};

export const isLoopbackHost = (hostname: string): boolean => LOOPBACK_HOSTS.includes(hostname.toLowerCase());

/** `wss://` anywhere; `ws://` only when the host is localhost, 127.0.0.1 or [::1]. No credentials. */
export function isAllowedRoomSocketUrl(text: string): boolean {
  if (/\s/.test(text)) return false;
  const url = parse(text);
  if (url === null || url.username !== "" || url.password !== "" || url.hash !== "") return false;
  if (url.protocol === "wss:") return url.hostname !== "";
  return url.protocol === "ws:" && isLoopbackHost(url.hostname);
}

/**
 * A rooms service address as the user gives it: `https://host[:port]`, or `http://` on a loopback
 * host. Only an origin: no path, query, fragment or credentials. Returns the origin as
 * `URL.origin` writes it, or null when the text is not allowed.
 */
export function parseServiceOrigin(text: string): string | null {
  const trimmed = text.trim().replace(/\/+$/, "");
  if (/\s/.test(trimmed)) return null;
  const url = parse(trimmed);
  if (url === null || url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  if (url.hostname === "") return null;
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return url.origin;
  return null;
}

/**
 * Whether the consent descriptor's `service.origin` names the service the app joined through. They
 * must be the same origin. One exception, for local development: a service reached over plain
 * http:// on a loopback host may describe itself as https:// with the same host and port, because
 * descriptors only carry https:// origins.
 */
export function descriptorOriginMatches(descriptorOrigin: string, joinedOrigin: string): boolean {
  const described = parse(descriptorOrigin);
  const joined = parse(joinedOrigin);
  if (described === null || joined === null) return false;
  if (described.origin === joined.origin) return true;
  return (
    joined.protocol === "http:" &&
    described.protocol === "https:" &&
    isLoopbackHost(joined.hostname) &&
    described.hostname.toLowerCase() === joined.hostname.toLowerCase() &&
    described.port === joined.port
  );
}
