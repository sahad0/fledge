// Remembers the window's size and position between runs, in a small JSON file in the app's
// profile folder. Pure functions decide where the window goes, so a saved position on a monitor
// that is no longer there can never put the window off screen.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const WindowState = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  maximized: z.boolean(),
});
export type WindowState = z.infer<typeof WindowState>;

/** The placement to open the window with. No x/y means "centre it". */
export interface Placement {
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
  readonly maximized: boolean;
}

export const DEFAULT_SIZE = { width: 1360, height: 860 } as const;
export const MIN_SIZE = { width: 800, height: 560 } as const;
/** How much of the window must be on a screen for a saved position to count. */
const MIN_VISIBLE = { width: 160, height: 80 } as const;

function overlap(a: Rect, b: Rect): { width: number; height: number } {
  return {
    width: Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
    height: Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  };
}

const fit = (size: number, min: number, max: number) => Math.max(Math.min(size, max), Math.min(min, max));

/**
 * Where to open the window, given the saved state (null on first run or when unreadable) and
 * the work areas of the displays now attached (the primary one first). A size larger than every
 * screen shrinks to the primary one; a position no longer visible is dropped and the window is
 * centred instead.
 */
export function placeWindow(saved: WindowState | null, workAreas: ReadonlyArray<Rect>): Placement {
  const primary = workAreas[0];
  if (saved === null || primary === undefined) {
    const width = primary === undefined ? DEFAULT_SIZE.width : fit(DEFAULT_SIZE.width, MIN_SIZE.width, primary.width);
    const height = primary === undefined ? DEFAULT_SIZE.height : fit(DEFAULT_SIZE.height, MIN_SIZE.height, primary.height);
    return { width, height, maximized: saved?.maximized ?? false };
  }
  const visibleOn = workAreas.find((area) => {
    const shared = overlap(saved, area);
    return shared.width >= MIN_VISIBLE.width && shared.height >= MIN_VISIBLE.height;
  });
  const area = visibleOn ?? primary;
  const width = fit(saved.width, MIN_SIZE.width, area.width);
  const height = fit(saved.height, MIN_SIZE.height, area.height);
  if (visibleOn === undefined) return { width, height, maximized: saved.maximized };
  // Keep the title bar reachable: never above the top of the screen it is on.
  const y = Math.max(saved.y, area.y);
  return { x: saved.x, y, width, height, maximized: saved.maximized };
}

/** The state to save from the window's normal (not maximized) bounds. */
export function stateFrom(bounds: Rect, maximized: boolean): WindowState {
  return {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
    maximized,
  };
}

export function loadWindowState(file: string): WindowState | null {
  try {
    const parsed = WindowState.safeParse(JSON.parse(readFileSync(file, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Writes through a temporary file, so a crash mid-write leaves the old state, not half a file. */
export function saveWindowState(file: string, state: WindowState): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(state)}\n`);
    renameSync(temporary, file);
  } catch (error) {
    console.warn(`Fledge: could not save the window position: ${error instanceof Error ? error.message : String(error)}`);
  }
}
