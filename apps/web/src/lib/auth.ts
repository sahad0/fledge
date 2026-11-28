const STORAGE_KEY = "fledge.token";

/**
 * Reads the UI token from the URL fragment (`#token=<t>`, or a bare `#<t>`) once, keeps it in
 * sessionStorage, and removes it from the address bar so it is not copied, bookmarked or logged.
 */
export function takeToken(): string | null {
  const fromHash = tokenFromHash(window.location.hash);
  if (fromHash !== null) {
    try {
      sessionStorage.setItem(STORAGE_KEY, fromHash);
    } catch {
      // Storage can be unavailable; the token still works for this page load.
    }
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    return fromHash;
  }
  try {
    return sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function forgetToken(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to forget.
  }
}

export function tokenFromHash(hash: string): string | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (raw === "") return null;
  if (raw.includes("=")) {
    const token = new URLSearchParams(raw).get("token");
    return token === null || token === "" ? null : token;
  }
  return /^[A-Za-z0-9._~-]{16,}$/.test(raw) ? raw : null;
}
