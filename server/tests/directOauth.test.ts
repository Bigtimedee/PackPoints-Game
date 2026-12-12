import express from "express";
import { createServer } from "http";
import type { AddressInfo } from "net";
import { afterEach, describe, expect, it } from "vitest";
import { registerAppleWebAuth, setAppleIdTokenVerifierForTests } from "../services/appleWebAuth";
import { registerGoogleWebAuth } from "../services/googleWebAuth";
import {
  resolveDirectIdentity,
  type DirectIdentityStore,
  type DirectProfile,
} from "../services/directOauthResolve";
import {
  APPLE_OAUTH_COOKIE,
  consumeOauthTicket,
  issueOauthTicket,
  resetOauthTicketsForTests,
  sealAppleOauthCookie,
} from "../services/oauthHandoff";

const envKeys = [
  "AUTH_DIRECT_GOOGLE_ENABLED",
  "AUTH_DIRECT_APPLE_ENABLED",
  "GOOGLE_OAUTH_CLIENT_ID",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "APPLE_SERVICES_ID",
  "APPLE_TEAM_ID",
  "APPLE_KEY_ID",
  "APPLE_PRIVATE_KEY",
  "WORKOS_API_KEY",
  "SESSION_SECRET",
] as const;

const prior = new Map<string, string | undefined>();

function saveEnv(): void {
  for (const key of envKeys) prior.set(key, process.env[key]);
  process.env.SESSION_SECRET = "test-session-secret-at-least-32-characters";
  delete process.env.AUTH_DIRECT_GOOGLE_ENABLED;
  delete process.env.AUTH_DIRECT_APPLE_ENABLED;
  delete process.env.GOOGLE_OAUTH_CLIENT_ID;
  delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  delete process.env.APPLE_SERVICES_ID;
  delete process.env.APPLE_TEAM_ID;
  delete process.env.APPLE_KEY_ID;
  delete process.env.APPLE_PRIVATE_KEY;
  delete process.env.WORKOS_API_KEY;
}

function restoreEnv(): void {
  for (const key of envKeys) {
    const value = prior.get(key);
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  setAppleIdTokenVerifierForTests(null);
  resetOauthTicketsForTests();
}

async function listen(app: express.Express): Promise<{ base: string; close: () => Promise<void> }> {
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

function store(seed: Partial<DirectIdentityStore> = {}): DirectIdentityStore & { created: string[]; identities: string[] } {
  const created: string[] = [];
  const identities: string[] = [];
  return {
    created,
    identities,
    findIdentity: async () => null,
    findAppleUser: async () => null,
    insertIdentity: async (input) => { identities.push(`${input.provider}:${input.providerUserId}:${input.userId}`); },
    findWorkosUsersByEmail: async () => [],
    fetchWorkosIdentities: async () => [],
    findUsersByEmail: async () => [],
    createUser: async () => {
      const id = `new-${created.length + 1}`;
      created.push(id);
      return { id };
    },
    ...seed,
  };
}

const google = (over: Partial<DirectProfile> = {}): DirectProfile => ({
  provider: "google",
  sub: "sub-google",
  email: "ada@example.com",
  emailVerified: true,
  ...over,
});

describe("direct oauth routes stay on WorkOS until enabled", () => {
  afterEach(restoreEnv);

  it("redirects Google and Apple start to WorkOS when the flags are off", async () => {
    saveEnv();
    const app = express();
    registerGoogleWebAuth(app);
    registerAppleWebAuth(app);
    const live = await listen(app);
    try {
      const googleRes = await fetch(`${live.base}/api/auth/google/start?signupSurface=modal`, { redirect: "manual" });
      const appleRes = await fetch(`${live.base}/api/auth/apple/start?signupSurface=auth`, { redirect: "manual" });
      expect(googleRes.status).toBe(302);
      expect(googleRes.headers.get("location")).toBe("/api/auth/workos/start?provider=GoogleOAuth&signupSurface=modal");
      expect(appleRes.status).toBe(302);
      expect(appleRes.headers.get("location")).toBe("/api/auth/workos/start?provider=AppleOAuth&signupSurface=auth");
    } finally {
      await live.close();
    }
  });
});

describe("direct identity resolution", () => {
  it("logs in the user that already owns the subject", async () => {
    const books = store({ findIdentity: async () => ({ userId: "user-existing" }) });
    const result = await resolveDirectIdentity(google(), books);
    expect(result).toEqual({ kind: "login", userId: "user-existing", created: false });
    expect(books.created).toEqual([]);
  });

  it("links a WorkOS user only when the IdP subject matches", async () => {
    const books = store({
      findWorkosUsersByEmail: async () => [{ id: "user-workos", workosUserId: "wos_1" }],
      fetchWorkosIdentities: async () => [{ provider: "GoogleOAuth", idpId: "sub-google" }],
    });
    const result = await resolveDirectIdentity(google(), books);
    expect(result).toEqual({ kind: "login", userId: "user-workos", created: false });
    expect(books.identities).toEqual(["google:sub-google:user-workos"]);
  });

  it("does not auto-link a local password user that only shares an email", async () => {
    const books = store({ findUsersByEmail: async () => [{ id: "user-local" }] });
    const result = await resolveDirectIdentity(google(), books);
    expect(result).toEqual({ kind: "link", userIds: ["user-local"] });
    expect(books.created).toEqual([]);
  });

  it("does not pick the first user when several emails match", async () => {
    const books = store({
      findUsersByEmail: async () => [{ id: "user-a" }, { id: "user-b" }],
    });
    const result = await resolveDirectIdentity(google(), books);
    expect(result).toEqual({ kind: "link", userIds: ["user-a", "user-b"] });
    expect(books.created).toEqual([]);
  });

  it("does not use an unverified email for a WorkOS link, and does not bind an Apple relay address", async () => {
    const unverified = store({
      findWorkosUsersByEmail: async () => [{ id: "user-workos", workosUserId: "wos_1" }],
      fetchWorkosIdentities: async () => [{ provider: "GoogleOAuth", idpId: "sub-google" }],
      findUsersByEmail: async () => [{ id: "user-local" }],
    });
    const held = await resolveDirectIdentity(google({ emailVerified: false }), unverified);
    expect(held).toEqual({ kind: "link", userIds: ["user-local"] });
    expect(unverified.identities).toEqual([]);

    const relay = store({
      findUsersByEmail: async () => [{ id: "user-other" }],
      findWorkosUsersByEmail: async () => [{ id: "user-workos", workosUserId: "wos_2" }],
      fetchWorkosIdentities: async () => [{ provider: "AppleOAuth", idpId: "someone-else" }],
    });
    const created = await resolveDirectIdentity({
      provider: "apple",
      sub: "apple-sub",
      email: "abc@privaterelay.appleid.com",
      emailVerified: "true",
    }, relay);
    expect(created).toEqual({ kind: "login", userId: "new-1", created: true });
  });
});

describe("Apple form_post handoff", () => {
  afterEach(restoreEnv);

  it("rejects a missing state cookie, a nonce mismatch, and a replayed finish ticket", async () => {
    saveEnv();
    process.env.AUTH_DIRECT_APPLE_ENABLED = "true";
    process.env.APPLE_SERVICES_ID = "com.packpts.web";
    process.env.APPLE_TEAM_ID = "TEAM";
    process.env.APPLE_KEY_ID = "KEY";
    process.env.APPLE_PRIVATE_KEY = "test-key";
    setAppleIdTokenVerifierForTests(async (_token, nonce) => {
      if (nonce !== "nonce-ok") throw new Error("nonce");
      return { sub: "apple-sub", email: "ada@example.com", email_verified: true, nonce };
    });
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    registerAppleWebAuth(app);
    const live = await listen(app);
    try {
      const missing = await fetch(`${live.base}/api/auth/apple/callback`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "state=abc&id_token=token",
      });
      expect(missing.status).toBe(303);
      expect(missing.headers.get("location")).toBe("/auth-error?reason=state_mismatch");

      const cookie = sealAppleOauthCookie({ state: "state-1", nonce: "nonce-bad", returnTo: null, signupSurface: null });
      const nonce = await fetch(`${live.base}/api/auth/apple/callback`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: `${APPLE_OAUTH_COOKIE}=${cookie}`,
        },
        body: "state=state-1&id_token=token",
      });
      expect(nonce.status).toBe(303);
      expect(nonce.headers.get("location")).toBe("/auth-error?reason=nonce");

      const ticket = issueOauthTicket({
        kind: "login",
        userId: "user-1",
        created: false,
        returnTo: null,
        provider: "apple",
        providerUserId: "apple-sub",
        email: null,
      });
      expect(consumeOauthTicket(ticket)?.kind).toBe("login");
      const replay = await fetch(`${live.base}/api/auth/apple/finish?ticket=${ticket}`, { redirect: "manual" });
      expect(replay.status).toBe(302);
      expect(replay.headers.get("location")).toBe("/auth-error?reason=ticket");
    } finally {
      await live.close();
    }
  });
});
