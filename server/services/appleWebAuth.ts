import type { Express, Request, Response } from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { appleClientSecret } from "./appleClientSecret";
import { finishDirectOauth, productionIdentityStore } from "./directOauthLogin";
import { resolveDirectIdentity, type WorkosIdpIdentity } from "./directOauthResolve";
import {
  appleRedirectUri,
  appleStateHash,
  appleStateMatches,
  clearAppleOauthCookie,
  consumeOauthTicket,
  directAppleEnabled,
  issueOauthTicket,
  loadOauthTicket,
  readAppleOauthCookie,
  safeAuthReturnTo,
  setAppleOauthCookie,
  workosStartFallback,
} from "./oauthHandoff";
import { funnelToken } from "./signupFunnel";
import { randomBytes } from "crypto";

const APPLE_ISS = "https://appleid.apple.com";
const appleJwks = createRemoteJWKSet(new URL(`${APPLE_ISS}/auth/keys`));

export type AppleIdClaims = {
  sub: string;
  email?: string;
  email_verified?: boolean | string;
  nonce?: string;
};

let verifyForTests: ((idToken: string, nonce: string) => Promise<AppleIdClaims>) | null = null;
let finishForTests: ((req: Request, res: Response) => Promise<void> | void) | null = null;

export function setAppleIdTokenVerifierForTests(fn: ((idToken: string, nonce: string) => Promise<AppleIdClaims>) | null): void {
  verifyForTests = fn;
}

export function setAppleFinishForTests(fn: ((req: Request, res: Response) => Promise<void> | void) | null): void {
  finishForTests = fn;
}

async function verifyAppleIdToken(idToken: string, nonce: string): Promise<AppleIdClaims> {
  if (verifyForTests) return verifyForTests(idToken, nonce);
  const { payload } = await jwtVerify(idToken, appleJwks, {
    issuer: APPLE_ISS,
    audience: process.env.APPLE_SERVICES_ID,
  });
  if (payload.nonce !== nonce) throw new Error("nonce");
  const sub = typeof payload.sub === "string" ? payload.sub : "";
  if (!sub) throw new Error("subject");
  return {
    sub,
    email: typeof payload.email === "string" ? payload.email : undefined,
    email_verified: payload.email_verified as boolean | string | undefined,
    nonce: typeof payload.nonce === "string" ? payload.nonce : undefined,
  };
}

async function workosIdentities(workosUserId: string): Promise<WorkosIdpIdentity[]> {
  if (!process.env.WORKOS_API_KEY) return [];
  const { WorkOS } = await import("@workos-inc/node");
  const api = new WorkOS(process.env.WORKOS_API_KEY);
  const rows = await api.userManagement.getUserIdentities(workosUserId);
  return rows.map((row) => ({ provider: row.provider, idpId: row.idpId }));
}

function appleName(raw: unknown): { firstName: string | null; lastName: string | null } {
  if (typeof raw !== "string" || !raw) return { firstName: null, lastName: null };
  try {
    const parsed = JSON.parse(raw) as { name?: { firstName?: string; lastName?: string } };
    return {
      firstName: parsed.name?.firstName || null,
      lastName: parsed.name?.lastName || null,
    };
  } catch {
    return { firstName: null, lastName: null };
  }
}

export function registerAppleWebAuth(app: Express): void {
  app.get("/api/auth/apple/start", (req: Request, res: Response) => {
    const query = req.query as Record<string, unknown>;
    if (!directAppleEnabled()) {
      res.redirect(302, workosStartFallback("AppleOAuth", query));
      return;
    }
    const state = randomBytes(24).toString("base64url");
    const nonce = randomBytes(24).toString("base64url");
    const returnTo = safeAuthReturnTo(query.returnTo);
    const signupSurface = funnelToken(query.signupSurface);
    setAppleOauthCookie(res, { state, nonce, returnTo, signupSurface });
    const params = new URLSearchParams({
      client_id: process.env.APPLE_SERVICES_ID || "",
      redirect_uri: appleRedirectUri(),
      response_type: "code id_token",
      response_mode: "form_post",
      scope: "name email",
      state,
      nonce,
    });
    res.redirect(`https://appleid.apple.com/auth/authorize?${params.toString()}`);
  });

  app.post("/api/auth/apple/callback", async (req: Request, res: Response) => {
    const cookie = readAppleOauthCookie(req);
    const state = typeof req.body?.state === "string" ? req.body.state : "";
    const idToken = typeof req.body?.id_token === "string" ? req.body.id_token : "";
    if (!cookie || !state || cookie.state !== state || !idToken) {
      res.redirect(303, "/auth-error?reason=state_mismatch");
      return;
    }
    try {
      const claims = await verifyAppleIdToken(idToken, cookie.nonce);
      if (claims.nonce && claims.nonce !== cookie.nonce) {
        res.redirect(303, "/auth-error?reason=nonce");
        return;
      }
      const name = appleName(req.body?.user);
      const profile = {
        provider: "apple" as const,
        sub: claims.sub,
        email: claims.email || null,
        emailVerified: claims.email_verified,
        firstName: name.firstName,
        lastName: name.lastName,
      };
      const result = await resolveDirectIdentity(profile, productionIdentityStore(workosIdentities));
      const ticket = issueOauthTicket(result.kind === "login"
        ? { kind: "login", userId: result.userId, created: result.created, returnTo: cookie.returnTo, provider: "apple", providerUserId: claims.sub, email: profile.email }
        : { kind: "link", userIds: result.userIds, returnTo: cookie.returnTo, provider: "apple", providerUserId: claims.sub, email: profile.email },
        appleStateHash(cookie.state));
      res.redirect(303, `/api/auth/apple/finish?ticket=${encodeURIComponent(ticket)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      console.error("[AppleAuth] callback failed", message || error);
      const reason = message === "nonce" ? "nonce" : "apple_callback_failed";
      res.redirect(303, `/auth-error?reason=${reason}`);
    }
  });

  app.get("/api/auth/apple/finish", async (req: Request, res: Response) => {
    const id = typeof req.query.ticket === "string" ? req.query.ticket : "";
    const loaded = id ? loadOauthTicket(id) : null;
    const cookie = readAppleOauthCookie(req);
    if (!loaded || !cookie || !appleStateMatches(cookie.state, loaded.stateHash)) {
      res.redirect(`/auth-error?reason=${loaded ? "state_mismatch" : "ticket"}`);
      return;
    }
    clearAppleOauthCookie(res);
    const ticket = consumeOauthTicket(id);
    if (!ticket) {
      res.redirect("/auth-error?reason=ticket");
      return;
    }
    if (finishForTests) {
      await finishForTests(req, res);
      return;
    }
    const profile = {
      provider: ticket.provider,
      sub: ticket.providerUserId,
      email: ticket.email,
      emailVerified: true as const,
    };
    const result = ticket.kind === "login"
      ? { kind: "login" as const, userId: ticket.userId, created: ticket.created }
      : { kind: "link" as const, userIds: ticket.userIds };
    try {
      await finishDirectOauth(req, res, profile, result, ticket.returnTo);
    } catch (error) {
      console.error("[AppleAuth] finish failed", error instanceof Error ? error.message : error);
      res.redirect("/auth-error?reason=apple_finish_failed");
    }
  });
}

export { appleClientSecret };
