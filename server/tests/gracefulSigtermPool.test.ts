import { afterEach, describe, expect, it, vi } from "vitest";
import { installGracefulShutdown } from "../startup/gracefulShutdown";
import { resetBackgroundWorkForTests, runBackgroundTick, trackBackgroundWork } from "../startup/backgroundWork";
import { isShuttingDown, resetShutdownStateForTests } from "../startup/shutdownState";
import { addShutdownHook, resetShutdownHooksForTests } from "../startup/shutdownHooks";
import { resetJobQueueShutdownForTests, scheduleRecurringJob, stopAllJobs } from "../jobs/pgJobQueue";

vi.mock("../db", () => ({
  pool: {
    connect: vi.fn(),
    query: vi.fn(),
    on: vi.fn(),
    end: vi.fn(),
  },
  db: {},
}));

describe("SIGTERM drains background queries before pool.end", () => {
  const stops: Array<() => void> = [];

  afterEach(async () => {
    for (const stop of stops) stop();
    stops.length = 0;
    await stopAllJobs(10);
    resetJobQueueShutdownForTests();
    resetBackgroundWorkForTests();
    resetShutdownHooksForTests();
    resetShutdownStateForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sets the shutdown flag, stops jobs, drains HTTP, then closes the pool once", async () => {
    const order: string[] = [];
    let releaseHttp: (() => void) | undefined;
    const closePool = vi.fn(async () => {
      order.push("pool");
    });
    const exit = vi.fn((code: number) => {
      order.push(`exit:${code}`);
    });
    addShutdownHook(async () => {
      order.push("jobs");
      await stopAllJobs(50);
    });
    const stop = installGracefulShutdown({
      server: {
        close: (callback) => {
          order.push("http-close");
          releaseHttp = () => callback();
        },
        closeIdleConnections: () => order.push("idle"),
      },
      closePool,
      exit,
      drainMs: 5_000,
      closeGraceMs: 2_000,
      backgroundDrainMs: 200,
      signals: ["SIGUSR2"],
    });
    stops.push(stop);

    process.emit("SIGUSR2");
    expect(isShuttingDown()).toBe(true);
    expect(order).toContain("http-close");
    expect(order).toContain("idle");
    expect(closePool).not.toHaveBeenCalled();
    releaseHttp!();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(order.indexOf("jobs")).toBeGreaterThan(-1);
    expect(order.indexOf("jobs")).toBeLessThan(order.indexOf("pool"));
    expect(order.indexOf("pool")).toBeLessThan(order.indexOf("exit:0"));
    expect(closePool).toHaveBeenCalledTimes(1);
  });

  it("does not throw when a late background tick queries after the pool has ended", async () => {
    let ended = false;
    const poolEnded = () => {
      throw new Error("Cannot use a pool after calling end on the pool");
    };
    const lateTick = trackBackgroundWork((async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      if (ended) poolEnded();
    })());

    const exit = vi.fn();
    const stop = installGracefulShutdown({
      server: { close: (callback) => callback() },
      closePool: async () => {
        ended = true;
      },
      exit,
      backgroundDrainMs: 5,
      signals: ["SIGUSR2"],
    });
    stops.push(stop);

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      process.emit("SIGUSR2");
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
      await lateTick;
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(unhandled).toEqual([]);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
    }
  });

  it("a recurring job tick started after shutdown does not query the pool", async () => {
    const { pool } = await import("../db");
    const query = pool.query as unknown as ReturnType<typeof vi.fn>;
    query.mockReset();
    scheduleRecurringJob("shutdown_probe", async () => {}, 60_000, false);
    const stop = installGracefulShutdown({
      server: { close: (callback) => callback() },
      closePool: async () => {},
      exit: () => {},
      signals: ["SIGUSR2"],
    });
    stops.push(stop);
    process.emit("SIGUSR2");
    expect(isShuttingDown()).toBe(true);
    runBackgroundTick(async () => {
      await pool.query("select 1");
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(query).not.toHaveBeenCalled();
  });
});
