import { and, asc, eq, isNotNull } from "drizzle-orm";
import { userIdentities, users } from "@shared/schema";
import { db } from "../db";
import type { WorkosIdpIdentity } from "./directOauthResolve";

export type WorkosBackfillResult = {
  scanned: number;
  linked: number;
  alreadyLinked: number;
  noProviderIdentity: number;
  errors: number;
  limit: number;
  offset: number;
};

const PROVIDER = { GoogleOAuth: "google", AppleOAuth: "apple" } as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function backfillWorkosIdentities(input: {
  dryRun?: boolean;
  limit?: number;
  offset?: number;
  fetchIdentities: (workosUserId: string) => Promise<WorkosIdpIdentity[]>;
  pauseMs?: number;
} ): Promise<WorkosBackfillResult> {
  const dryRun = input.dryRun !== false;
  const limit = input.limit ?? 200;
  const offset = input.offset ?? 0;
  const rows = await db.select({ id: users.id, workosUserId: users.workosUserId }).from(users)
    .where(isNotNull(users.workosUserId))
    .orderBy(asc(users.id))
    .limit(limit)
    .offset(offset);
  const result: WorkosBackfillResult = { scanned: 0, linked: 0, alreadyLinked: 0, noProviderIdentity: 0, errors: 0, limit, offset };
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
      if (dryRun) {
        result.linked += 1;
        continue;
      }
      const inserted = await db.insert(userIdentities).values({
        userId: row.id,
        provider,
        providerUserId: item.idpId,
        emailVerified: true,
      }).onConflictDoNothing().returning({ id: userIdentities.id });
      if (inserted.length === 0) result.alreadyLinked += 1;
      else result.linked += 1;
    }
  }
  return result;
}
