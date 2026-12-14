import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DAILY5_GUEST_STREAK_KEY,
  readGuestDaily5Streak,
  recordGuestDaily5Streak,
  shouldShowDaily5HomeScreenHint,
} from "../daily5GuestStreak";

const mem = new Map<string, string>();

afterEach(() => {
  mem.clear();
});

function installStorage(): void {
  const localStorage = {
    getItem: (key: string) => mem.get(key) ?? null,
    setItem: (key: string, value: string) => { mem.set(key, value); },
    removeItem: (key: string) => { mem.delete(key); },
  };
  vi.stubGlobal("window", { localStorage, sessionStorage: localStorage });
  vi.stubGlobal("localStorage", localStorage);
}

describe("guest Daily 5 streak", () => {
  it("increments, ignores a repeat of the same day, and resets after a gap", () => {
    installStorage();
    expect(recordGuestDaily5Streak("2026-07-04")).toEqual({ days: 1, lastDate: "2026-07-04" });
    expect(recordGuestDaily5Streak("2026-07-04").days).toBe(1);
    expect(recordGuestDaily5Streak("2026-07-05").days).toBe(2);
    expect(recordGuestDaily5Streak("2026-07-08")).toEqual({ days: 1, lastDate: "2026-07-08" });
    expect(readGuestDaily5Streak().days).toBe(1);
    expect(mem.get(DAILY5_GUEST_STREAK_KEY)).toContain("2026-07-08");
  });

  it("shows the Home Screen hint only for mobile Safari outside a standalone app", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
    expect(shouldShowDaily5HomeScreenHint({ ua: iphone, standalone: false, dismissed: false })).toBe(true);
    expect(shouldShowDaily5HomeScreenHint({ ua: iphone, standalone: true, dismissed: false })).toBe(false);
    expect(shouldShowDaily5HomeScreenHint({ ua: iphone, standalone: false, dismissed: true })).toBe(false);
    expect(shouldShowDaily5HomeScreenHint({
      ua: iphone.replace("Safari", "CriOS"),
      standalone: false,
      dismissed: false,
    })).toBe(false);
    expect(shouldShowDaily5HomeScreenHint({
      ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
      standalone: false,
      dismissed: false,
    })).toBe(false);
  });
});
