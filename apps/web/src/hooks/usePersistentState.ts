import { useCallback, useState } from "react";

function read<T>(key: string, fallback: T, valid: (value: unknown) => value is T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const value: unknown = JSON.parse(raw);
    return valid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

/**
 * State mirrored to localStorage under `key`, for per-browser conveniences such as pane sizes and
 * ticked checklist items. Storage can be missing or full; the state still works for this page.
 */
export function usePersistentState<T>(key: string, fallback: T, valid: (value: unknown) => value is T) {
  const [value, setValue] = useState<T>(() => read(key, fallback, valid));
  const set = useCallback(
    (next: T) => {
      setValue(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Not saved; it still applies until the page reloads.
      }
    },
    [key],
  );
  return [value, set] as const;
}

export const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
