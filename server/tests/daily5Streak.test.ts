import { describe, expect, it } from "vitest";
import {
  liveDaily5StreakDays,
  mergeDaily5Streak,
  recordDaily5Streak,
  verifiedGuestStreakDays,
  visibleStreakLabel,
} from "@shared/daily5Streak";
import { getPackptsDayKey, msUntilPackptsMidnight, packptsMidnightUtc } from "@shared/packptsDay";

describe("Daily 5 streak", () => {
  it("increments on the next Chicago day and stays put on the same day", () => {
    const first = recordDaily5Streak({ days: 0, lastDate: null }, "2026-03-08");
    expect(first).toEqual({ days: 1, lastDate: "2026-03-08" });
    expect(recordDaily5Streak(first, "2026-03-08")).toEqual(first);
    expect(recordDaily5Streak(first, "2026-03-09")).toEqual({ days: 2, lastDate: "2026-03-09" });
  });

  it("resets when a Chicago day is skipped, including across DST", () => {
    const spring = recordDaily5Streak({ days: 4, lastDate: "2026-03-07" }, "2026-03-09");
    expect(spring).toEqual({ days: 1, lastDate: "2026-03-09" });
    const fall = recordDaily5Streak({ days: 6, lastDate: "2026-10-31" }, "2026-11-02");
    expect(fall).toEqual({ days: 1, lastDate: "2026-11-02" });
    expect(recordDaily5Streak({ days: 6, lastDate: "2026-11-01" }, "2026-11-02").days).toBe(7);
  });

  it("merges the larger live streak and ignores a stale guest or server count", () => {
    const today = "2026-07-04";
    expect(mergeDaily5Streak(
      { days: 5, lastDate: "2026-07-03" },
      { days: 3, lastDate: "2026-07-04" },
      today,
    )).toEqual({ days: 5, lastDate: "2026-07-03" });
    expect(mergeDaily5Streak(
      { days: 2, lastDate: "2026-06-01" },
      { days: 3, lastDate: "2026-07-04" },
      today,
    )).toEqual({ days: 3, lastDate: "2026-07-04" });
    expect(liveDaily5StreakDays({ days: 9, lastDate: "2026-07-01" }, today)).toBe(0);
    expect(visibleStreakLabel(1)).toBeNull();
    expect(visibleStreakLabel(3)).toBe("3-day streak");
  });
});

describe("guest streak merge is bounded by server records", () => {
  const runs = ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-14"];
  it("never credits more days than the server saw as consecutive completions", () => {
    expect(verifiedGuestStreakDays(runs, "2026-12-12", 200)).toBe(3);
    expect(verifiedGuestStreakDays(runs, "2026-12-12", 2)).toBe(2);
    expect(verifiedGuestStreakDays(runs, "2026-12-14", 200)).toBe(1);
  });
  it("credits nothing when the server has no run on the claimed last day or no runs at all", () => {
    expect(verifiedGuestStreakDays(runs, "2026-12-13", 7)).toBe(0);
    expect(verifiedGuestStreakDays([], "2026-12-14", 199)).toBe(0);
    expect(verifiedGuestStreakDays(runs, "not-a-date", 5)).toBe(0);
    expect(verifiedGuestStreakDays(runs, "2026-12-12", 0)).toBe(0);
  });
});

describe("Daily 5 countdown target", () => {
  it("hits zero at the next Chicago midnight, not UTC midnight, on both sides of DST", () => {
    const springStart = packptsMidnightUtc("2026-03-08");
    const springEnd = packptsMidnightUtc("2026-03-09");
    expect(getPackptsDayKey(springStart)).toBe("2026-03-08");
    expect(getPackptsDayKey(new Date(springStart.getTime() - 1))).toBe("2026-03-07");
    expect(springEnd.getTime() - springStart.getTime()).toBe(23 * 60 * 60 * 1000);
    const justAfterSpring = new Date(springStart.getTime() + 1000);
    expect(msUntilPackptsMidnight(justAfterSpring)).toBe(springEnd.getTime() - justAfterSpring.getTime());
    expect(getPackptsDayKey(new Date("2026-03-08T05:30:00.000Z"))).toBe("2026-03-07");

    const fallStart = packptsMidnightUtc("2026-11-01");
    const fallEnd = packptsMidnightUtc("2026-11-02");
    expect(fallEnd.getTime() - fallStart.getTime()).toBe(25 * 60 * 60 * 1000);
    expect(getPackptsDayKey(new Date(fallEnd.getTime() - 1))).toBe("2026-11-01");
    expect(getPackptsDayKey(fallEnd)).toBe("2026-11-02");
    expect(fallEnd.toISOString()).not.toBe("2026-11-02T00:00:00.000Z");
  });
});
