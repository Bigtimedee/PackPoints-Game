import type { Request, Response } from "express";
import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { appleUsers, userIdentities, users, type IdentityProvider } from "@shared/schema";
import { db } from "../db";
import { identityService } from "./identityService";
import {
  resolveDirectIdentity,
  type DirectIdentityStore,
  type DirectProfile,
  type DirectResolve,
  type WorkosIdpIdentity,
} from "./directOauthResolve";
import {
  applySignupAttribution,
  chooseFirstTouch,
  clearAttributionCookie,
  clearSessionAttribution,
  readAttributionCookie,
  readSessionAttribution,
  riskCtxFrom,
} from "../lib/signupAttribution";
import { recordFunnelEvent } from "./funnel";
import { signupFunnelPath } from "./signupFunnel";
import * as accessService from "./accessService";

function emailOccupied(emailNormalized: string, rawEmailLower?: string | null) {
  const legacyValues = [emailNormalized];
  if (rawEmailLower && rawEmailLower !== emailNormalized) legacyValues.push(rawEmailLower);
  return or(
    eq(users.emailNormalized, emailNormalized),
    ...legacyValues.map((value) => and(isNull(users.emailNormalized), sql`lower(${users.email}) = ${value}`)),
  );
}

export function productionIdentityStore(fetchWorkosIdentities: (workosUserId: string) => Promise<WorkosIdpIdentity[]>): DirectIdentityStore {
  return {
    async findIdentity(provider, providerUserId) {
      const [row] = await db.select({ userId: userIdentities.userId }).from(userIdentities).where(and(
        eq(userIdentities.provider, provider),
        eq(userIdentities.providerUserId, providerUserId),
      )).limit(1);
      return row ?? null;
    },
    async findAppleUser(appleUserId) {
      const [row] = await db.select({ userId: appleUsers.userId }).from(appleUsers).where(eq(appleUsers.appleUserId, appleUserId)).limit(1);
      return row ?? null;
    },
    async insertIdentity(input) {
      await identityService.createIdentity(input.userId, input.provider, input.providerUserId, input.email, input.emailVerified);
    },
    async findWorkosUsersByEmail(emailNormalized, rawEmailLower) {
      return db.select({ id: users.id, workosUserId: users.workosUserId }).from(users).where(and(
        isNotNull(users.workosUserId),
        emailOccupied(emailNormalized, rawEmailLower),
      )).then((rows) => rows.flatMap((row) => row.workosUserId ? [{ id: row.id, workosUserId: row.workosUserId }] : []));
    },
    fetchWorkosIdentities,
    async findUsersByEmail(emailNormalized, rawEmailLower) {
      return db.select({ id: users.id }).from(users).where(emailOccupied(emailNormalized, rawEmailLower));
    },
    async createUser(input) {
      const base = (input.email?.split("@")[0] || `${input.provider}_user`).replace(/[^A-Za-z0-9_]/g, "").slice(0, 24) || `${input.provider}_user`;
      let username = base;
      let n = 1;
      while (await db.select({ id: users.id }).from(users).where(eq(users.username, username)).limit(1).then((rows) => rows.length > 0)) {
        username = `${base}${n}`;
        n += 1;
      }
      const { storage } = await import("../storage");
      const user = await storage.createWorkosUser({
        workosUserId: null,
        email: input.email || undefined,
        firstName: input.firstName || username,
        lastName: input.lastName || undefined,
        username,
        oauthProvider: input.provider,
      }, { provider: input.provider });
      return { id: user.id };
    },
  };
}

async function regenerateSession(req: Request): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

async function saveSession(req: Request): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    req.session.save((err) => (err ? reject(err) : resolve()));
  });
}

/** Shared post-login. Does not set localUserId for a link challenge. */
export async function finishDirectOauth(
  req: Request,
  res: Response,
  profile: DirectProfile,
  result: DirectResolve,
  returnTo: string | null,
): Promise<void> {
  const provider = profile.provider as IdentityProvider;
  const clientInfo = { ipAddress: req.ip || req.socket.remoteAddress, userAgent: req.headers["user-agent"] };
  if (result.kind === "link") {
    const challenge = await identityService.createPendingLinkChallenge(
      req.sessionID,
      provider,
      profile.sub,
      profile.email,
      result.userIds.length === 1 ? result.userIds[0] : undefined,
    );
    await regenerateSession(req);
    req.session.pendingLinkChallengeId = challenge.id;
    await saveSession(req);
    const masked = identityService.maskEmail(profile.email || "");
    res.redirect(`/auth/link-required?provider=${provider}&email=${encodeURIComponent(masked)}`);
    return;
  }

  const { storage } = await import("../storage");
  const user = await storage.getUser(result.userId);
  if (user && (user.status === "PENDING" || user.status === "WAITLISTED")) {
    try { await accessService.tryActivateUser(user.id, clientInfo); } catch { /* non-fatal */ }
  }
  if (user && !user.oauthProvider) {
    try { await storage.setOauthProviderIfEmpty(user.id, profile.provider); } catch { /* non-fatal */ }
  }
  try {
    const { claimAnonForUser } = await import("./anonIdentity");
    await claimAnonForUser(req, res, result.userId);
  } catch { /* non-fatal */ }
  try {
    const { noteGrowthActivity } = await import("./growthStage1");
    await noteGrowthActivity(result.userId);
  } catch { /* non-fatal */ }

  if (result.created) {
    const attribution = chooseFirstTouch(readAttributionCookie(req), readSessionAttribution(req));
    clearAttributionCookie(res);
    clearSessionAttribution(req);
    await applySignupAttribution(result.userId, attribution, profile.provider, await riskCtxFrom(req), profile.provider);
    recordFunnelEvent(req, "signup_complete", {
      userId: result.userId,
      mode: profile.provider,
      path: signupFunnelPath(profile.provider, attribution?.refCode),
    });
  }

  await regenerateSession(req);
  req.session.localUserId = result.userId;
  await saveSession(req);
  res.redirect(returnTo || (result.created ? "/auth/success?welcome=1" : "/auth/success"));
}
