import { useEffect, useRef, useState } from "react";

export interface PollState<T> {
  data: T | undefined;
  error: Error | undefined;
  loaded: boolean;
}

/** Polls `fetcher` every `intervalMs`. Keeps the last good data when a poll fails. */
export function usePolling<T>(fetcher: (signal: AbortSignal) => Promise<T>, intervalMs: number): PollState<T> {
  const [state, setState] = useState<PollState<T>>({ data: undefined, error: undefined, loaded: false });
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      try {
        const data = await fetcherRef.current(ctrl.signal);
        if (!ctrl.signal.aborted) setState({ data, error: undefined, loaded: true });
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setState((prev) => ({ ...prev, error: err instanceof Error ? err : new Error(String(err)), loaded: true }));
      }
      if (!ctrl.signal.aborted) timer = setTimeout(tick, intervalMs);
    };
    void tick();

    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [intervalMs]);

  return state;
}
