import { and, eq, isNotNull } from "drizzle-orm";
import { userIdentities, users } from "@shared/schema";
import { db } from "../db";
import type { WorkosIdpIdentity } from "./directOauthResolve";

export type WorkosBackfillResult = {
  scanned: number;
  linked: number;
  alreadyLinked: number;
  noProviderIdentity: number;
  errors: number;
};

const PROVIDER = { GoogleOAuth: "google", AppleOAuth: "apple" } as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function backfillWorkosIdentities(input: {
  dryRun?: boolean;
  fetchIdentities: (workosUserId: string) => Promise<WorkosIdpIdentity[]>;
  pauseMs?: number;
} ): Promise<WorkosBackfillResult> {
  const rows = await db.select({ id: users.id, workosUserId: users.workosUserId }).from(users).where(isNotNull(users.workosUserId));
  const result: WorkosBackfillResult = { scanned: 0, linked: 0, alreadyLinked: 0, noProviderIdentity: 0, errors: 0 };
  for (const row of rows) {
    if (!row.workosUserId) continue;
    result.scanned += 1;
    if (input.pauseMs) await sleep(input.pauseMs);
    let identities: WorkosIdpIdentity[] = [];
    try {
      identities = await input.fetchIdentities(row.workosUserId);
    } catch (error) {
      result.errors += 1;
      console.error("[WorkosBackfill] identities failed", error instanceof Error ? error.message : error);
      continue;
    }
    const usable = identities.filter((item) => item.provider === "GoogleOAuth" || item.provider === "AppleOAuth");
    if (usable.length === 0) {
      result.noProviderIdentity += 1;
      continue;
    }
    for (const item of usable) {
      const provider = PROVIDER[item.provider as "GoogleOAuth" | "AppleOAuth"];
      const [existing] = await db.select({ id: userIdentities.id }).from(userIdentities).where(and(
        eq(userIdentities.provider, provider),
        eq(userIdentities.providerUserId, item.idpId),
      )).limit(1);
      if (existing) {
        result.alreadyLinked += 1;
        continue;
      }
      if (!input.dryRun) {
        await db.insert(userIdentities).values({
          userId: row.id,
          provider,
          providerUserId: item.idpId,
          emailVerified: true,
        });
      }
      result.linked += 1;
    }
  }
  return result;
}
