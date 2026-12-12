import type { Express, Request, Response } from "express";
import * as client from "openid-client";
import { finishDirectOauth, productionIdentityStore } from "./directOauthLogin";
import { directGoogleEnabled, googleRedirectUri, safeAuthReturnTo, workosStartFallback } from "./oauthHandoff";
import { funnelToken } from "./signupFunnel";
import type { WorkosIdpIdentity } from "./directOauthResolve";

type GoogleSession = {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string | null;
  signupSurface: string | null;
};

let discoveryConfig: Promise<client.Configuration> | null = null;

async function googleConfig(): Promise<client.Configuration> {
  if (!discoveryConfig) {
    discoveryConfig = client.discovery(
      new URL("https://accounts.google.com"),
      process.env.GOOGLE_OAUTH_CLIENT_ID || "",
      process.env.GOOGLE_OAUTH_CLIENT_SECRET || "",
    );
  }
  return discoveryConfig;
}

async function workosIdentities(workosUserId: string): Promise<WorkosIdpIdentity[]> {
  if (!process.env.WORKOS_API_KEY) return [];
  const { WorkOS } = await import("@workos-inc/node");
  const api = new WorkOS(process.env.WORKOS_API_KEY);
  const rows = await api.userManagement.getUserIdentities(workosUserId);
  return rows.map((row) => ({ provider: row.provider, idpId: row.idpId }));
}

export function registerGoogleWebAuth(app: Express): void {
  app.get("/api/auth/google/start", async (req: Request, res: Response) => {
    const query = req.query as Record<string, unknown>;
    if (!directGoogleEnabled()) {
      res.redirect(302, workosStartFallback("GoogleOAuth", query));
      return;
    }
    try {
      const config = await googleConfig();
      const codeVerifier = client.randomPKCECodeVerifier();
      const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
      const state = client.randomState();
      const nonce = client.randomNonce();
      const returnTo = safeAuthReturnTo(query.returnTo);
      const signupSurface = funnelToken(query.signupSurface);
      (req.session as Request["session"] & { directGoogle?: GoogleSession }).directGoogle = {
        state, nonce, codeVerifier, returnTo, signupSurface,
      };
      const url = client.buildAuthorizationUrl(config, {
        redirect_uri: googleRedirectUri(),
        scope: "openid email profile",
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        state,
        nonce,
      });
      req.session.save((err) => {
        if (err) {
          res.redirect("/auth-error?reason=session_error");
          return;
        }
        res.redirect(url.href);
      });
    } catch (error) {
      console.error("[GoogleAuth] start failed", error instanceof Error ? error.message : error);
      res.redirect("/auth-error?reason=google_start_failed");
    }
  });

  app.get("/api/auth/google/callback", async (req: Request, res: Response) => {
    const pending = (req.session as Request["session"] & { directGoogle?: GoogleSession }).directGoogle;
    delete (req.session as Request["session"] & { directGoogle?: GoogleSession }).directGoogle;
    if (!pending || !directGoogleEnabled()) {
      res.redirect("/auth-error?reason=state_mismatch");
      return;
    }
    try {
      const config = await googleConfig();
      const current = new URL(`${googleRedirectUri()}${req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : ""}`);
      const tokens = await client.authorizationCodeGrant(config, current, {
        pkceCodeVerifier: pending.codeVerifier,
        expectedState: pending.state,
        expectedNonce: pending.nonce,
        idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (!claims || claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") {
        res.redirect("/auth-error?reason=issuer");
        return;
      }
      if (claims.aud !== process.env.GOOGLE_OAUTH_CLIENT_ID) {
        res.redirect("/auth-error?reason=audience");
        return;
      }
      const sub = typeof claims.sub === "string" ? claims.sub : "";
      if (!sub) {
        res.redirect("/auth-error?reason=no_subject");
        return;
      }
      const email = typeof claims.email === "string" ? claims.email : null;
      const emailVerified = claims.email_verified === true || claims.email_verified === "true";
      const store = productionIdentityStore(workosIdentities);
      const { resolveDirectIdentity } = await import("./directOauthResolve");
      const result = await resolveDirectIdentity({
        provider: "google",
        sub,
        email,
        emailVerified,
        firstName: typeof claims.given_name === "string" ? claims.given_name : null,
        lastName: typeof claims.family_name === "string" ? claims.family_name : null,
      }, store);
      await finishDirectOauth(req, res, {
        provider: "google",
        sub,
        email,
        emailVerified,
      }, result, pending.returnTo);
    } catch (error) {
      console.error("[GoogleAuth] callback failed", error instanceof Error ? error.message : error);
      res.redirect("/auth-error?reason=google_callback_failed");
    }
  });
}
