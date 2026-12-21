import { isPoolEndedError, isShuttingDown } from "./shutdownState";

type TimerHandle = ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>;

const timers = new Set<TimerHandle>();
const inflight = new Set<Promise<unknown>>();

/** Keep a handle so SIGTERM can clear the warmer or scheduler. */
export function registerBackgroundTimer<T extends TimerHandle>(handle: T): T {
  timers.add(handle);
  return handle;
}

export function stopBackgroundTimers(): void {
  for (const handle of timers) {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
    clearInterval(handle as ReturnType<typeof setInterval>);
  }
  timers.clear();
}

/** Track a background promise so shutdown can wait for it before pool.end(). */
export function trackBackgroundWork<T>(work: Promise<T>): Promise<void> {
  const tracked: Promise<void> = work.then(
    () => undefined,
    (err) => {
      if (isShuttingDown() && isPoolEndedError(err)) return;
      console.error("[Shutdown] background work failed:", err instanceof Error ? err.message : err);
    },
  ).finally(() => {
    inflight.delete(tracked);
  });
  inflight.add(tracked);
  return tracked;
}

export async function drainBackgroundWork(timeoutMs: number): Promise<void> {
  const pending = [...inflight];
  if (pending.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled(pending),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Start a tracked tick unless shutdown has already begun. */
export function runBackgroundTick(work: () => Promise<unknown>): void {
  if (isShuttingDown()) return;
  void trackBackgroundWork(work().catch(() => {}));
}

export function resetBackgroundWorkForTests(): void {
  stopBackgroundTimers();
  inflight.clear();
}
