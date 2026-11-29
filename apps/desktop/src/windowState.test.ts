import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { DEFAULT_SIZE, loadWindowState, MIN_SIZE, placeWindow, saveWindowState, stateFrom } from "./windowState.ts";

const PRIMARY = { x: 0, y: 0, width: 1920, height: 1040 };
const LEFT = { x: -1280, y: 0, width: 1280, height: 984 };
const LAPTOP = { x: 0, y: 0, width: 1280, height: 760 };

describe("placeWindow", () => {
  it("opens centred at the default size the first time", () => {
    expect(placeWindow(null, [PRIMARY])).toEqual({ ...DEFAULT_SIZE, maximized: false });
  });

  it("shrinks the default size to a small screen", () => {
    expect(placeWindow(null, [LAPTOP])).toEqual({ width: 1280, height: 760, maximized: false });
  });

  it("restores a saved position and size that are still on screen", () => {
    const saved = { x: 100, y: 80, width: 1200, height: 800, maximized: false };
    expect(placeWindow(saved, [PRIMARY])).toEqual(saved);
  });

  it("restores a window on a second monitor that is still attached", () => {
    const saved = { x: -1200, y: 40, width: 1100, height: 900, maximized: true };
    expect(placeWindow(saved, [PRIMARY, LEFT])).toEqual(saved);
  });

  it("centres a window whose monitor is gone, sized to fit the primary screen", () => {
    const saved = { x: -1200, y: 40, width: 1270, height: 980, maximized: false };
    expect(placeWindow(saved, [LAPTOP])).toEqual({ width: 1270, height: 760, maximized: false });
  });

  it("centres a window that is only a sliver on screen", () => {
    const saved = { x: 1900, y: 100, width: 1000, height: 700, maximized: false };
    expect(placeWindow(saved, [PRIMARY])).toEqual({ width: 1000, height: 700, maximized: false });
  });

  it("keeps the title bar below the top of the screen", () => {
    const saved = { x: 200, y: -300, width: 1000, height: 700, maximized: false };
    expect(placeWindow(saved, [PRIMARY])).toEqual({ x: 200, y: 0, width: 1000, height: 700, maximized: false });
  });

  it("never goes below the minimum size, nor above the screen", () => {
    const tiny = { x: 10, y: 10, width: 200, height: 100, maximized: false };
    expect(placeWindow(tiny, [PRIMARY])).toMatchObject(MIN_SIZE);
    const huge = { x: 0, y: 0, width: 5000, height: 3000, maximized: false };
    expect(placeWindow(huge, [PRIMARY])).toMatchObject({ width: PRIMARY.width, height: PRIMARY.height });
  });

  it("opens at the default size when no display is reported", () => {
    expect(placeWindow({ x: 1, y: 1, width: 900, height: 700, maximized: true }, [])).toEqual({
      ...DEFAULT_SIZE,
      maximized: true,
    });
  });
});

describe("saving and loading", () => {
  const dir = mkdtempSync(join(tmpdir(), "fledge-window-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("round-trips the normal bounds and the maximized flag", () => {
    const file = join(dir, "profile", "window-state.json");
    saveWindowState(file, stateFrom({ x: 10.4, y: 20.6, width: 1000, height: 700 }, true));
    expect(loadWindowState(file)).toEqual({ x: 10, y: 21, width: 1000, height: 700, maximized: true });
    expect(readFileSync(file, "utf8").endsWith("\n")).toBe(true);
  });

  it("treats a missing, broken or foreign file as no saved state", () => {
    expect(loadWindowState(join(dir, "missing.json"))).toBeNull();
    const broken = join(dir, "broken.json");
    writeFileSync(broken, "{ not json");
    expect(loadWindowState(broken)).toBeNull();
    const foreign = join(dir, "foreign.json");
    writeFileSync(foreign, JSON.stringify({ x: "1", width: -5 }));
    expect(loadWindowState(foreign)).toBeNull();
  });
});
