/** Shared SIGTERM/SIGINT flag. Background DB loops bail out once this is set. */
let shuttingDown = false;

export function beginShutdown(): void {
  shuttingDown = true;
}

export function isShuttingDown(): boolean {
  return shuttingDown;
}

export function resetShutdownStateForTests(): void {
  shuttingDown = false;
}

export function isPoolEndedError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? "");
  return /Cannot use a pool after calling end on the pool/i.test(message);
}
