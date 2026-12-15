// Retries a failed fleet load by itself, waiting a little longer each time, until one succeeds.
// Until 15 Dec 2026 a slow or failed fleet load waited for the 30-second refresh timer or the
// user's Retry click, and the panel showed a red "timed out" box in the meantime.
export const FLEET_RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 24_000];

export function createFleetRetry({win = globalThis.window, run, delays = FLEET_RETRY_DELAYS_MS} = {}) {
  let failures = 0;
  let timer = null;
  let cancelled = false;
  return {
    // Schedules the next attempt unless one is already waiting. True while a retry is due.
    fail() {
      if (cancelled) return false;
      if (timer !== null) return true;
      const delay = delays[Math.min(failures, delays.length - 1)];
      failures += 1;
      timer = win.setTimeout(() => {
        timer = null;
        if (!cancelled) run();
      }, delay);
      return true;
    },
    succeed() {
      failures = 0;
      if (timer !== null) win.clearTimeout(timer);
      timer = null;
    },
    cancel() {
      cancelled = true;
      if (timer !== null) win.clearTimeout(timer);
      timer = null;
    },
    get failures() { return failures; },
  };
}
