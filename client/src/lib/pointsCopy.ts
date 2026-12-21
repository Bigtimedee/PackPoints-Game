// Points clarity copy deck. Strings are final. No em or en dashes.
import { maxBundleRedeemableCents } from "@shared/rebateEconomics";

export interface PointsExpiry {
  earnedDays: number | null;
  purchasedDays: number | null;
  bonusDays: number | null;
}

export interface PointsValue {
  rebateLive: boolean;
  centsPerPoint?: number;
  policyEffectiveFrom?: string | null;
  sources?: string[];
  expiry: PointsExpiry | null;
  payoutMinimum?: { cents: number; display: string };
  holdDays?: number;
  asOf?: string;
}

export function formatUsd(cents: number): string {
  return `$${(Math.floor(cents) / 100).toFixed(2)}`;
}

/** Null whenever rebates are not live or the API gave no rate. */
export function usdFor(value: PointsValue | undefined, points: number): string | null {
  if (!value || !value.rebateLive || typeof value.centsPerPoint !== "number") return null;
  return formatUsd(points * value.centsPerPoint);
}

export const PRIMARY = {
  live: "Name the player. Earn points. Build a streak and climb the leaderboard.",
  soon: "Name the player. Earn points. Build a streak and climb the leaderboard.",
};

export function stripSteps(live: boolean) {
  return [
    { title: "Play", body: "Name the player" },
    { title: "Earn", body: "Points land in your wallet" },
    live ? { title: "Keep going", body: "Streaks and the leaderboard" } : { title: "Keep going", body: "Streaks and the leaderboard" },
  ];
}

export function valueLine(points: number, usd: string | null): string {
  const n = points.toLocaleString("en-US");
  if (usd) return `You have ${n} points in your wallet.`;
  return `You have ${n} points. Keep playing to add more.`;
}

export const GUEST_KEEP = "Sign up to keep these points.";
export const FOOTNOTE_LIVE = "Points update after each finished game.";
export function primaryCta(live: boolean) {
  return live ? "See how points work" : "See how points work";
}

export function pageSteps(live: boolean, holdDays?: number, payoutMin?: string) {
  void live;
  void holdDays;
  void payoutMin;
  return [
    { title: "Play and earn", body: "Name the player on each card. Correct answers earn points into your wallet." },
    live
      ? { title: "Build a streak", body: "Finish the Daily 5 on consecutive days. Sign in to keep that streak with your points." }
      : { title: "Build a streak", body: "Finish the Daily 5 on consecutive days. Sign in to keep that streak with your points." },
    live
      ? { title: "Climb the leaderboard", body: "Solo rounds and 1v1 matches add more points. The leaderboard ranks players by the points they earn." }
      : { title: "Climb the leaderboard", body: "Solo rounds and 1v1 matches add more points. The leaderboard ranks players by the points they earn." },
  ];
}

function daysPhrase(days: number): string {
  return days === 365 ? "365 days" : `${days} day${days === 1 ? "" : "s"}`;
}

/** Built from the live expiration policy. Matches the copy deck when the policy is 365 / never / 90. */
export function expiryAnswer(expiry: PointsExpiry | null): string {
  const e = expiry ?? { earnedDays: null, purchasedDays: null, bonusDays: null };
  const parts: string[] = [];
  parts.push(
    e.earnedDays == null
      ? "Points you earn by playing don't expire."
      : `Points you earn by playing last ${daysPhrase(e.earnedDays)} from when you earn them.`,
  );
  parts.push(
    e.purchasedDays == null
      ? "Points you buy never expire."
      : `Points you buy last ${daysPhrase(e.purchasedDays)} from when you buy them.`,
  );
  parts.push(e.bonusDays == null ? "Bonus points don't expire." : `Bonus points last ${daysPhrase(e.bonusDays)}.`);
  return parts.join(" ");
}

export function checkoutAnswer(live: boolean): string {
  return live
    ? "No. You buy on eBay exactly like normal. The rebate comes from PackPTS once eBay confirms the purchase."
    : "No. You buy on eBay exactly like normal. The rebate comes from PackPTS once eBay confirms the purchase.";
}

export function addingAnswer(live: boolean, expiry: PointsExpiry | null): string {
  void live;
  void expiry;
  return "Points you buy land in the same wallet as points you earn by playing.";
}

/** Cash-out FAQ. Live only; both values come from /api/points/value. Null hides the question. */
export function cashOutAnswer(value: PointsValue | undefined): string | null {
  if (!value || !value.rebateLive) return null;
  const min = value.payoutMinimum?.display;
  const days = value.holdDays;
  if (!min || typeof days !== "number" || days <= 0) return null;
  return `Once you have ${min} in rebates that are at least ${days} days old.`;
}

export const WALLET = {
  title: "Your points",
  balance: (points: number) => `${points.toLocaleString("en-US")} points`,
  live: (_usd: string) => "Points stay in your wallet. Play Daily 5, solo rounds, and 1v1 matches to earn more.",
  soon: "Points stay in your wallet. Play Daily 5, solo rounds, and 1v1 matches to earn more.",
  expiring: (n: number) => `${n.toLocaleString("en-US")} points expire in the next 30 days.`,
  link: "How points work",
  close: "Close",
};

/** Dollar cap for the points a bundle grants: 25% of the price paid. */
export function bundleRebateCapUsd(priceCents: number): string {
  return formatUsd(maxBundleRedeemableCents(priceCents));
}

/** Store package line. The cap is 25% of the price, not the face value of the points. */
export function storeLine(usd: string | null, expiry: PointsExpiry | null, loaded: boolean): string {
  void usd;
  const never = loaded && (!expiry || expiry.purchasedDays == null);
  return never
    ? "Bought points land in your wallet and never expire."
    : "Bought points land in your wallet.";
}

/** Hold and payout line. Values come live from /api/points/value. Null until loaded. */
export function holdLine(value: PointsValue | undefined): string | null {
  if (!value || !value.rebateLive || typeof value.holdDays !== "number" || !value.payoutMinimum) return null;
  return `Rebates are held ${value.holdDays} days, then you can cash out from ${value.payoutMinimum.display}. Payouts are reviewed before they're sent.`;
}

/**
 * Listing badge. maxCreditCents is already the quote ceiling: userRebateCents
 * runs before the daily, weekly and balance caps. Hidden under 25 cents.
 * Do not multiply again.
 */
export const UP_TO_BACK_MIN_CENTS = 25;
export function upToBackLabel(maxCreditCents: number | null | undefined): string | null {
  if (typeof maxCreditCents !== "number" || !Number.isFinite(maxCreditCents) || maxCreditCents < UP_TO_BACK_MIN_CENTS) return null;
  return `About ${formatUsd(maxCreditCents)} back`;
}

export const SIGNUP_BODY_LIVE = "Save your points and keep your streak on one profile.";

export const ONBOARDING = { title: "Name the player. Earn points.", start: "Start playing", skip: "Skip" };

/** Tour step 2 body, switched on rebateLive like the rest of the deck. */
export function tourEarnStep(live: boolean): string {
  return live
    ? "Correct answers earn PackPTS (points) into your wallet. Build a streak and climb the leaderboard."
    : "Correct answers earn PackPTS (points) into your wallet. Build a streak and climb the leaderboard.";
}

/** Home hero line. */
export const HOME_HERO = {
  live: "Earn PackPTS for every right answer.",
  soon: "Earn PackPTS for every right answer.",
};

/** Home hero type. No money amounts, no point values. */
export const HOME_HERO_TYPE = {
  subhead: "Classic sports cards with the name hidden. Four choices. Pick the right one.",
  steps: [
    { key: "Name", rest: "the player on the card." },
    { key: "Earn PackPTS", rest: "for every right answer." },
    { key: "Keep going", rest: "to build a streak and climb the leaderboard." },
  ],
  trust: "Free to play. Try a round without an account.",
};

/** Splits the kit H1 into its two sentences so the second can take the accent. */
export function heroHeadline(h1: string): string[] {
  const parts = h1.split(/(?<=\.)\s+/).filter(Boolean);
  return parts.length === 2 ? parts : [h1];
}
