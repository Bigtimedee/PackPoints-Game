import { db } from "../db";
import { users, streakState, streakClaimLog } from "@shared/schema";
import { eq, and, gte, lte, isNotNull, sql } from "drizzle-orm";
import { sendStreakReminderEmail, sendReEngagementEmail } from "./emailService";
import { registerBackgroundTimer } from "../startup/backgroundWork";
import { isShuttingDown } from "../startup/shutdownState";

// Activity family matches admin retention cohorts (event_log / last-played),
// not signup date. These loops do not compute D1/D7/D30 — see
// server/services/retentionCohorts.ts for the weekly proof definition.

let lastStreakReminderDate = "";
let lastReEngagementDate = "";

export type StreakReminderCandidate = {
  userId: string;
  currentDays: number;
  email: string | null;
  username: string | null;
  /** True when solo or 1v1 wrote a streak claim for lastActiveLocalDate. Daily 5 does not. */
  soloOrMatchClaim: boolean;
};

/** The at-risk email is the pre-#423 solo/1v1 reminder. A Daily 5 completion does not write streak_claim_log. */
export function shouldSendStreakReminder(row: Pick<StreakReminderCandidate, "currentDays" | "soloOrMatchClaim">): boolean {
  return row.currentDays >= 3 && row.soloOrMatchClaim;
}

export async function sendStreakReminderBatch(deps?: {
  load?: () => Promise<StreakReminderCandidate[]>;
  send?: (email: string, username: string, streakDays: number) => Promise<void>;
}): Promise<{ sent: number; considered: number }> {
  // Users with streak >= 3 who last played yesterday are at risk of losing it today.
  // Only a streak_claim_log row for that day counts. Daily 5 updates streak_state and does not claim.
  const yesterday = new Date();
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const yesterdayStr = yesterday.toISOString().slice(0, 10);

  const load = deps?.load ?? (async () => {
    const rows = await db
      .select({
        userId: streakState.userId,
        currentDays: streakState.currentDays,
        email: users.email,
        username: users.username,
      })
      .from(streakState)
      .innerJoin(users, eq(streakState.userId, users.id))
      .where(
        and(
          gte(streakState.currentDays, 3),
          eq(streakState.lastActiveLocalDate, yesterdayStr),
          eq(users.status, "ACTIVE"),
          isNotNull(users.email),
          sql`exists (
            select 1 from ${streakClaimLog}
            where ${streakClaimLog.userId} = ${streakState.userId}
              and ${streakClaimLog.localDate} = ${streakState.lastActiveLocalDate}
          )`,
        ),
      );
    return rows.map((row) => ({ ...row, soloOrMatchClaim: true }));
  });
  const send = deps?.send ?? sendStreakReminderEmail;
  const atRiskUsers = await load();

  let sent = 0;
  for (const user of atRiskUsers) {
    if (!user.email || !user.username || !shouldSendStreakReminder(user)) continue;
    try {
      await send(user.email, user.username, user.currentDays);
      sent++;
    } catch (err) {
      console.error("[RetentionEmails] Streak reminder failed for user:", user.userId, err);
    }
  }

  console.log(`[RetentionEmails] Streak reminder batch complete: ${sent}/${atRiskUsers.length} emails sent`);
  return { sent, considered: atRiskUsers.length };
}

export async function sendReEngagementBatch(): Promise<void> {
  // Users who last played 3–7 days ago — lapsed but not too far gone
  const today = new Date().toISOString().slice(0, 10);

  const threeDaysAgo = new Date();
  threeDaysAgo.setUTCDate(threeDaysAgo.getUTCDate() - 3);
  const threeDaysAgoStr = threeDaysAgo.toISOString().slice(0, 10);

  const sevenDaysAgo = new Date();
  sevenDaysAgo.setUTCDate(sevenDaysAgo.getUTCDate() - 7);
  const sevenDaysAgoStr = sevenDaysAgo.toISOString().slice(0, 10);

  const lapsedUsers = await db
    .select({
      userId: streakState.userId,
      email: users.email,
      username: users.username,
      lastActiveLocalDate: streakState.lastActiveLocalDate,
      correctAnswers: users.correctAnswers,
    })
    .from(streakState)
    .innerJoin(users, eq(streakState.userId, users.id))
    .where(
      and(
        lte(streakState.lastActiveLocalDate, threeDaysAgoStr),
        gte(streakState.lastActiveLocalDate, sevenDaysAgoStr),
        eq(users.status, "ACTIVE"),
        isNotNull(users.email),
      ),
    );

  let sent = 0;
  for (const user of lapsedUsers) {
    if (!user.email || !user.username) continue;
    const lastDate = user.lastActiveLocalDate ?? sevenDaysAgoStr;
    const daysSince = Math.round(
      (new Date(today).getTime() - new Date(lastDate).getTime()) / (1000 * 60 * 60 * 24),
    );
    try {
      await sendReEngagementEmail(user.email, user.username, daysSince, user.correctAnswers ?? 0);
      sent++;
    } catch (err) {
      console.error("[RetentionEmails] Re-engagement failed for user:", user.userId, err);
    }
  }

  console.log(`[RetentionEmails] Re-engagement batch complete: ${sent}/${lapsedUsers.length} emails sent`);
}

export function startRetentionEmailLoops(): void {
  registerBackgroundTimer(setInterval(async () => {
    if (isShuttingDown()) return;
    const today = new Date().toISOString().slice(0, 10);
    const utcHour = new Date().getUTCHours();

    // Streak reminders at ~20:00 UTC (3 PM ET) — once per day
    if (utcHour === 20 && lastStreakReminderDate !== today) {
      lastStreakReminderDate = today;
      sendStreakReminderBatch().catch(err =>
        console.error("[RetentionEmails] Streak reminder batch error:", err),
      );
    }

    // Re-engagement emails at ~14:00 UTC (9 AM ET) — once per day
    if (utcHour === 14 && lastReEngagementDate !== today) {
      lastReEngagementDate = today;
      sendReEngagementBatch().catch(err =>
        console.error("[RetentionEmails] Re-engagement batch error:", err),
      );
    }
  }, 60 * 60 * 1000)); // check every hour

  console.log("[RetentionEmails] Retention email loops started");
}
