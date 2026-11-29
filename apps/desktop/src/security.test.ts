import { describe, expect, it } from "vitest";

import {
  externalUrl,
  isAllowedPermission,
  isAllowedRequest,
  isAppUrl,
  REMOTE_DEBUGGING_ENV,
  remoteDebuggingAllowed,
} from "./security.ts";

const ORIGIN = "http://127.0.0.1:4317";

describe("isAppUrl", () => {
  it("accepts only pages of the local server", () => {
    expect(isAppUrl(`${ORIGIN}/sessions/abc#token=x`, ORIGIN)).toBe(true);
    expect(isAppUrl(`${ORIGIN}/launch/code`, ORIGIN)).toBe(true);
    expect(isAppUrl("http://localhost:4317/", ORIGIN)).toBe(false);
    expect(isAppUrl("http://127.0.0.1:4318/", ORIGIN)).toBe(false);
    expect(isAppUrl("https://example.com/", ORIGIN)).toBe(false);
    expect(isAppUrl("file:///C:/Windows/win.ini", ORIGIN)).toBe(false);
    expect(isAppUrl("not a url", ORIGIN)).toBe(false);
  });
});

describe("externalUrl", () => {
  it("hands http and https links to the system browser", () => {
    expect(externalUrl("https://code.claude.com/docs/en/setup", ORIGIN)).toBe("https://code.claude.com/docs/en/setup");
    expect(externalUrl("http://example.com", ORIGIN)).toBe("http://example.com/");
  });

  it("refuses other schemes and the local server itself", () => {
    expect(externalUrl("file:///C:/Windows/System32/calc.exe", ORIGIN)).toBeNull();
    expect(externalUrl("javascript:alert(1)", ORIGIN)).toBeNull();
    expect(externalUrl("ms-settings:privacy", ORIGIN)).toBeNull();
    expect(externalUrl(`${ORIGIN}/`, ORIGIN)).toBeNull();
    expect(externalUrl("", ORIGIN)).toBeNull();
  });
});

describe("isAllowedPermission", () => {
  it("lets the app's own pages write to the clipboard", () => {
    expect(isAllowedPermission("clipboard-sanitized-write", `${ORIGIN}/sessions/abc`, ORIGIN)).toBe(true);
    // The check handler passes an origin, the request handler a full URL.
    expect(isAllowedPermission("clipboard-sanitized-write", ORIGIN, ORIGIN)).toBe(true);
    expect(isAllowedPermission("clipboard-sanitized-write", `${ORIGIN}/`, ORIGIN)).toBe(true);
  });

  it("denies clipboard writes from anywhere else", () => {
    expect(isAllowedPermission("clipboard-sanitized-write", "https://example.com/", ORIGIN)).toBe(false);
    expect(isAllowedPermission("clipboard-sanitized-write", "http://127.0.0.1:4318/", ORIGIN)).toBe(false);
    expect(isAllowedPermission("clipboard-sanitized-write", "http://localhost:4317/", ORIGIN)).toBe(false);
    expect(isAllowedPermission("clipboard-sanitized-write", "", ORIGIN)).toBe(false);
    expect(isAllowedPermission("clipboard-sanitized-write", undefined, ORIGIN)).toBe(false);
  });

  it("denies every other permission, clipboard reads included, even to the app", () => {
    for (const permission of [
      "clipboard-read",
      "media",
      "notifications",
      "geolocation",
      "display-capture",
      "fullscreen",
      "openExternal",
      "fileSystem",
      "hid",
      "serial",
      "usb",
    ]) {
      expect(isAllowedPermission(permission, ORIGIN, ORIGIN), permission).toBe(false);
    }
  });
});

describe("remoteDebuggingAllowed", () => {
  it("is always allowed when running from the repository", () => {
    expect(remoteDebuggingAllowed(false, {})).toBe(true);
  });

  it("is ignored in a packaged build unless the test variable is exactly 1", () => {
    expect(remoteDebuggingAllowed(true, {})).toBe(false);
    expect(remoteDebuggingAllowed(true, { [REMOTE_DEBUGGING_ENV]: "0" })).toBe(false);
    expect(remoteDebuggingAllowed(true, { [REMOTE_DEBUGGING_ENV]: "true" })).toBe(false);
    expect(remoteDebuggingAllowed(true, { [REMOTE_DEBUGGING_ENV]: "1" })).toBe(true);
  });
});

describe("isAllowedRequest", () => {
  it("allows the local server over HTTP and WebSocket", () => {
    expect(isAllowedRequest(`${ORIGIN}/assets/index.js`, ORIGIN)).toBe(true);
    expect(isAllowedRequest(`${ORIGIN}/api/sessions`, ORIGIN)).toBe(true);
    expect(isAllowedRequest("ws://127.0.0.1:4317/ws/terminals/1", ORIGIN)).toBe(true);
  });

  it("allows in-memory content and the developer tools", () => {
    expect(isAllowedRequest("data:image/svg+xml,%3Csvg%3E", ORIGIN)).toBe(true);
    expect(isAllowedRequest("blob:http://127.0.0.1:4317/1234", ORIGIN)).toBe(true);
    expect(isAllowedRequest("devtools://devtools/bundled/inspector.html", ORIGIN)).toBe(true);
  });

  it("blocks remote content, other local ports and local files", () => {
    expect(isAllowedRequest("https://fonts.googleapis.com/css", ORIGIN)).toBe(false);
    expect(isAllowedRequest("http://127.0.0.1:4318/api/sessions", ORIGIN)).toBe(false);
    expect(isAllowedRequest("wss://example.com/socket", ORIGIN)).toBe(false);
    expect(isAllowedRequest("ws://127.0.0.1:9999/", ORIGIN)).toBe(false);
    expect(isAllowedRequest("file:///C:/Users/me/.ssh/id_ed25519", ORIGIN)).toBe(false);
    expect(isAllowedRequest("not a url", ORIGIN)).toBe(false);
  });
});
