import { describe, it, expect } from "vitest";
import { selectDailyToPrune, selectPressureBackupsToPrune, DAILY_KEEP, PRESSURE_BOOT_KEEP } from "../services/dbBackupService";

const day = (i: number) => new Date(Date.UTC(2026, 9, 1 + i)).toISOString();

describe("daily DB backup retention", () => {
  it("keeps 7 daily dumps", () => expect(DAILY_KEEP).toBe(7));

  it("prunes only daily dumps beyond the newest 7", () => {
    const daily = Array.from({ length: 30 }, (_, i) => ({ name: `daily-${i}.dump`, mtime: day(i) }));
    const prepush = Array.from({ length: 14 }, (_, i) => ({ name: `pre-push-${i}.dump`, mtime: day(i) }));
    const victims = selectDailyToPrune([...daily, ...prepush]);
    expect(victims).toHaveLength(23);
    expect(victims.every((n) => n.startsWith("daily-"))).toBe(true);
    for (let i = 23; i < 30; i++) expect(victims).not.toContain(`daily-${i}.dump`);
  });

  it("no-op at or under 7", () => {
    const daily = Array.from({ length: 7 }, (_, i) => ({ name: `daily-${i}.dump`, mtime: day(i) }));
    expect(selectDailyToPrune(daily)).toEqual([]);
  });

  it("never deletes the most recent backup even with keep=0", () => {
    const b = [{ name: "daily-a.dump", mtime: day(2) }, { name: "daily-b.dump", mtime: day(1) }];
    expect(selectDailyToPrune(b, 0)).toEqual(["daily-b.dump"]);
  });

  it("under pressure keeps the newest 2 pre-push dumps and the newest 7 daily dumps", () => {
    expect(PRESSURE_BOOT_KEEP).toBe(2);
    expect(DAILY_KEEP).toBe(7);
    const backups = [
      ...Array.from({ length: 6 }, (_, i) => ({ name: `pre-push-${i}.dump`, mtime: day(i) })),
      ...Array.from({ length: 10 }, (_, i) => ({ name: `daily-${i}.dump`, mtime: day(i) })),
    ];
    const victims = selectPressureBackupsToPrune(backups);
    expect(victims.filter((name) => name.startsWith("pre-push-")).sort()).toEqual([
      "pre-push-0.dump", "pre-push-1.dump", "pre-push-2.dump", "pre-push-3.dump",
    ]);
    expect(victims.filter((name) => name.startsWith("daily-")).sort()).toEqual([
      "daily-0.dump", "daily-1.dump", "daily-2.dump",
    ]);
    for (const keep of ["pre-push-4.dump", "pre-push-5.dump"]) expect(victims).not.toContain(keep);
    for (let i = 3; i < 10; i++) expect(victims).not.toContain(`daily-${i}.dump`);
  });

  it("pressure prune is a no-op at the floors", () => {
    const backups = [
      { name: "pre-push-a.dump", mtime: day(3) },
      { name: "pre-push-b.dump", mtime: day(2) },
      ...Array.from({ length: 7 }, (_, i) => ({ name: `daily-${i}.dump`, mtime: day(i) })),
    ];
    expect(selectPressureBackupsToPrune(backups)).toEqual([]);
  });
});
