import { recordDaily5Streak, type Daily5StreakRecord } from "@shared/daily5Streak";

export const DAILY5_GUEST_STREAK_KEY = "packpts_d5_streak";
const A2HS_DISMISS_KEY = "packpts_d5_a2hs_dismissed";

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readGuestDaily5Streak(): Daily5StreakRecord {
  const raw = storage()?.getItem(DAILY5_GUEST_STREAK_KEY);
  if (!raw) return { days: 0, lastDate: null };
  try {
    const parsed = JSON.parse(raw) as { days?: unknown; lastDate?: unknown };
    const days = typeof parsed.days === "number" && Number.isFinite(parsed.days) ? Math.max(0, Math.floor(parsed.days)) : 0;
    const lastDate = typeof parsed.lastDate === "string" ? parsed.lastDate : null;
    return { days, lastDate };
  } catch {
    return { days: 0, lastDate: null };
  }
}

export function recordGuestDaily5Streak(completedDate: string): Daily5StreakRecord {
  const next = recordDaily5Streak(readGuestDaily5Streak(), completedDate);
  try {
    storage()?.setItem(DAILY5_GUEST_STREAK_KEY, JSON.stringify(next));
  } catch {
    // private mode: the result screen can still show this return value
  }
  return next;
}

export async function syncGuestDaily5Streak(userId: string): Promise<void> {
  const guest = readGuestDaily5Streak();
  if (!userId || guest.days < 1 || !guest.lastDate) return;
  const mark = `packpts_d5_streak_merged_${userId}`;
  const stamp = `${guest.lastDate}:${guest.days}`;
  try {
    if (window.sessionStorage.getItem(mark) === stamp) return;
  } catch {
    // continue and post
  }
  const res = await fetch("/api/streak/merge-guest", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ days: guest.days, lastDate: guest.lastDate }),
  });
  if (!res.ok) return;
  try {
    window.sessionStorage.setItem(mark, stamp);
  } catch {
    // the next load can post again; the merge is idempotent
  }
}

export function shouldShowDaily5HomeScreenHint(input: {
  ua: string;
  platform?: string;
  maxTouchPoints?: number;
  standalone: boolean;
  dismissed: boolean;
}): boolean {
  if (input.dismissed || input.standalone) return false;
  const ua = input.ua || "";
  const iphone = /iPhone|iPad|iPod/.test(ua) || (input.platform === "MacIntel" && (input.maxTouchPoints ?? 0) > 1);
  const safari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|Chrome/.test(ua);
  return iphone && safari;
}

export function daily5HomeScreenHintDismissed(): boolean {
  return storage()?.getItem(A2HS_DISMISS_KEY) === "1";
}

export function dismissDaily5HomeScreenHint(): void {
  try {
    storage()?.setItem(A2HS_DISMISS_KEY, "1");
  } catch {
    // stay dismissed for this view via component state
  }
}
