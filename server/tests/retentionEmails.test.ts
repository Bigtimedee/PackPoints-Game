import { describe, expect, it } from "vitest";
import { sendStreakReminderBatch, shouldSendStreakReminder } from "../services/retentionEmails";

describe("streak at-risk email", () => {
  it("does not email a Daily 5 streak and still emails a solo or 1v1 streak", async () => {
    expect(shouldSendStreakReminder({ currentDays: 4, soloOrMatchClaim: false })).toBe(false);
    expect(shouldSendStreakReminder({ currentDays: 2, soloOrMatchClaim: true })).toBe(false);
    expect(shouldSendStreakReminder({ currentDays: 4, soloOrMatchClaim: true })).toBe(true);

    const sent: string[] = [];
    const result = await sendStreakReminderBatch({
      load: async () => [
        { userId: "daily-only", currentDays: 5, email: "daily@example.com", username: "daily", soloOrMatchClaim: false },
        { userId: "solo", currentDays: 4, email: "solo@example.com", username: "solo", soloOrMatchClaim: true },
      ],
      send: async (_email, username) => { sent.push(username); },
    });
    expect(sent).toEqual(["solo"]);
    expect(result).toEqual({ sent: 1, considered: 2 });
  });

  it("keeps the claim-log gate in the live query", async () => {
    const src = await import("fs/promises").then((fs) => fs.readFile(new URL("../services/retentionEmails.ts", import.meta.url), "utf8"));
    expect(src).toContain("streakClaimLog");
    expect(src).toContain("soloOrMatchClaim");
  });
});

describe("Daily 5 streak write", () => {
  it("upserts in one statement so a second completion cannot increment again", async () => {
    const src = await import("fs/promises").then((fs) => fs.readFile(new URL("../services/streakService.ts", import.meta.url), "utf8"));
    const start = src.indexOf("async recordDaily5Completion");
    const end = src.indexOf("async verifiedGuestDaily5Days");
    const fn = src.slice(start, end);
    expect(fn).toContain("onConflictDoUpdate");
    expect(fn).toContain("lastActiveLocalDate");
    expect(fn).not.toContain("getOrCreateStreakState");
  });
});
