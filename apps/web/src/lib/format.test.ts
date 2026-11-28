import { describe, expect, it } from "vitest";

import { baseName, formatClock, formatCountdown, formatDuration, msBetween, truncate, workspaceLabel } from "./format.ts";

describe("formatClock", () => {
  it("pads minutes and seconds", () => {
    expect(formatClock(0)).toBe("00:00");
    expect(formatClock(440)).toBe("07:20");
  });
  it("adds hours past an hour", () => {
    expect(formatClock(3725)).toBe("1:02:05");
  });
  it("treats negative input as zero", () => {
    expect(formatClock(-5)).toBe("00:00");
  });
});

describe("formatDuration", () => {
  it("uses seconds, minutes, then hours", () => {
    expect(formatDuration(45_000)).toBe("45 s");
    expect(formatDuration(52 * 60_000)).toBe("52 min");
    expect(formatDuration(65 * 60_000)).toBe("1 h 5 min");
    expect(formatDuration(120 * 60_000)).toBe("2 h");
  });
});

describe("formatCountdown", () => {
  it("shows time left", () => {
    expect(formatCountdown((38 * 60 + 12) * 1000)).toBe("38:12 left");
  });
  it("rounds partial seconds up so it never shows 0:00 early", () => {
    expect(formatCountdown(500)).toBe("0:01 left");
  });
  it("shows time over the limit", () => {
    expect(formatCountdown(-(2 * 60 + 3) * 1000)).toBe("2:03 over");
  });
  it("shows hours for long limits", () => {
    expect(formatCountdown(90 * 60_000)).toBe("1:30:00 left");
  });
});

describe("small helpers", () => {
  it("takes the last segment of Windows and POSIX paths", () => {
    expect(baseName("C:\\Users\\you\\code\\payments-api")).toBe("payments-api");
    expect(baseName("/home/you/code/shop-cart/")).toBe("shop-cart");
  });
  it("names the workspace from workspaceName, else the last path segment", () => {
    expect(workspaceLabel({ workspaceRoot: "C:\\Users\\you\\code\\payments-api", workspaceName: "payments" })).toBe("payments");
    expect(workspaceLabel({ workspaceRoot: "C:\\Users\\you\\code\\payments-api" })).toBe("payments-api");
    expect(workspaceLabel({ workspaceRoot: "shop-cart", workspaceName: " " })).toBe("shop-cart");
  });
  it("truncates on one line", () => {
    expect(truncate("a\n  b c", 10)).toBe("a b c");
    expect(truncate("abcdefghijkl", 6)).toBe("abcde…");
  });
  it("measures between stamps", () => {
    expect(msBetween("2026-11-28T12:00:00Z", "2026-11-28T12:00:02Z")).toBe(2000);
    expect(msBetween(null, "2026-11-28T12:00:02Z")).toBeNull();
  });
});
