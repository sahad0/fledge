import { useCallback, useEffect, useRef, useState, type DependencyList } from "react";

export type AsyncState<T> =
  | { readonly status: "loading"; readonly data: T | null; readonly error: null }
  | { readonly status: "success"; readonly data: T; readonly error: null }
  | { readonly status: "error"; readonly data: T | null; readonly error: unknown };

export interface AsyncResult<T> {
  readonly state: AsyncState<T>;
  /** Fetches again. With `quiet`, the current data stays on screen while it loads. */
  readonly reload: (options?: { quiet?: boolean }) => void;
}

/** Runs `load` when `deps` change, ignoring results from runs that were superseded. */
export function useAsync<T>(load: () => Promise<T>, deps: DependencyList): AsyncResult<T> {
  const [state, setState] = useState<AsyncState<T>>({ status: "loading", data: null, error: null });
  const [nonce, setNonce] = useState(0);
  const quietRef = useRef(false);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    let current = true;
    if (!quietRef.current) setState({ status: "loading", data: null, error: null });
    quietRef.current = false;
    loadRef.current().then(
      (data) => {
        if (current) setState({ status: "success", data, error: null });
      },
      (error: unknown) => {
        if (current) setState((previous) => ({ status: "error", data: previous.data, error }));
      },
    );
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- callers pass the deps of `load`
  }, [...deps, nonce]);

  const reload = useCallback((options?: { quiet?: boolean }) => {
    quietRef.current = options?.quiet ?? false;
    setNonce((value) => value + 1);
  }, []);

  return { state, reload };
}
