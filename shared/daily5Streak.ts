/**
 * Daily 5 streak math. Days are America/Chicago keys from packptsDay.
 * A gap (anything other than the same day or the next day) resets to 1
 * on completion. Merge keeps the larger live streak and does not award points.
 */
import { addPackptsDays, isPackptsDayKey } from "./packptsDay";

export type Daily5StreakRecord = {
  days: number;
  lastDate: string | null;
};

export function liveDaily5StreakDays(record: Daily5StreakRecord, today: string): number {
  if (record.days < 1 || !record.lastDate || !isPackptsDayKey(record.lastDate) || !isPackptsDayKey(today)) return 0;
  if (record.lastDate === today) return record.days;
  if (addPackptsDays(record.lastDate, 1) === today) return record.days;
  return 0;
}

/** Record a Daily 5 completion on `completedDate`. Same day is unchanged. */
export function recordDaily5Streak(record: Daily5StreakRecord, completedDate: string): Daily5StreakRecord {
  if (!isPackptsDayKey(completedDate)) return { days: Math.max(0, record.days), lastDate: record.lastDate };
  if (record.lastDate === completedDate) {
    return { days: Math.max(record.days, 1), lastDate: completedDate };
  }
  if (record.lastDate && isPackptsDayKey(record.lastDate) && addPackptsDays(record.lastDate, 1) === completedDate) {
    return { days: Math.max(0, record.days) + 1, lastDate: completedDate };
  }
  return { days: 1, lastDate: completedDate };
}

/** Max of the two streaks that are still live on `today`. A stale count is 0. */
export function mergeDaily5Streak(server: Daily5StreakRecord, guest: Daily5StreakRecord, today: string): Daily5StreakRecord {
  const serverDays = liveDaily5StreakDays(server, today);
  const guestDays = liveDaily5StreakDays(guest, today);
  const days = Math.max(serverDays, guestDays);
  if (days < 1) return { days: 0, lastDate: server.lastDate };
  if (serverDays === guestDays) {
    const lastDate = [server.lastDate, guest.lastDate].filter((value): value is string => !!value).sort().at(-1) ?? null;
    return { days, lastDate };
  }
  return {
    days,
    lastDate: serverDays > guestDays ? server.lastDate : guest.lastDate,
  };
}

/** Shown on the result screen and the share card. One day is silent. */
export function visibleStreakLabel(days: number): string | null {
  if (!Number.isFinite(days) || days < 2) return null;
  return `${Math.floor(days)}-day streak`;
}

/**
 * Server-side bound for a guest streak claim: the run of consecutive completed Daily 5 days
 * ending on `lastDate` that the server itself recorded, never more than `claimedDays`.
 */
export function verifiedGuestStreakDays(completedDates: readonly string[], lastDate: string, claimedDays: number): number {
  if (!isPackptsDayKey(lastDate) || !Number.isFinite(claimedDays) || claimedDays < 1) return 0;
  const done = new Set(completedDates);
  let days = 0;
  let cursor = lastDate;
  while (days < claimedDays && done.has(cursor)) {
    days += 1;
    cursor = addPackptsDays(cursor, -1);
  }
  return days;
}
