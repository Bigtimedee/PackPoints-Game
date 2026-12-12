import { normalizeEmail } from "../auth/normalizeEmail";

export type DirectProvider = "google" | "apple";

export type DirectProfile = {
  provider: DirectProvider;
  sub: string;
  email: string | null;
  emailVerified: boolean | string | null | undefined;
  firstName?: string | null;
  lastName?: string | null;
};

export type WorkosIdpIdentity = {
  provider: string;
  idpId: string;
};

export type DirectIdentityStore = {
  findIdentity(provider: DirectProvider, providerUserId: string): Promise<{ userId: string } | null>;
  findAppleUser(appleUserId: string): Promise<{ userId: string } | null>;
  insertIdentity(input: {
    userId: string;
    provider: DirectProvider;
    providerUserId: string;
    email: string | null;
    emailVerified: boolean;
  }): Promise<void>;
  findWorkosUsersByEmail(emailNormalized: string): Promise<{ id: string; workosUserId: string }[]>;
  fetchWorkosIdentities(workosUserId: string): Promise<WorkosIdpIdentity[]>;
  findUsersByEmail(emailNormalized: string): Promise<{ id: string }[]>;
  createUser(input: {
    provider: DirectProvider;
    email: string | null;
    emailNormalized: string | null;
    firstName: string | null;
    lastName: string | null;
  }): Promise<{ id: string }>;
};

export type DirectResolve =
  | { kind: "login"; userId: string; created: boolean }
  | { kind: "link"; userIds: string[] };

const WORKOS_PROVIDER = { google: "GoogleOAuth", apple: "AppleOAuth" } as const;

export function emailIsVerified(value: boolean | string | null | undefined): boolean {
  return value === true || value === "true";
}

export function isAppleRelayEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return email.trim().toLowerCase().endsWith("@privaterelay.appleid.com");
}

export function normalizedOauthEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const trimmed = email.trim();
  if (!trimmed.includes("@")) return null;
  return normalizeEmail(trimmed);
}

function workosIdpMatches(provider: DirectProvider, sub: string, identities: readonly WorkosIdpIdentity[]): boolean {
  const expected = WORKOS_PROVIDER[provider];
  return identities.some((row) => row.provider === expected && row.idpId === sub);
}

/**
 * Takeover-safe. Email alone never logs someone into an existing account.
 * Several email matches become a link challenge and are never reduced to the first row.
 */
export async function resolveDirectIdentity(profile: DirectProfile, store: DirectIdentityStore): Promise<DirectResolve> {
  const sub = profile.sub.trim();
  const verified = emailIsVerified(profile.emailVerified);
  const emailNormalized = normalizedOauthEmail(profile.email);
  const relay = isAppleRelayEmail(emailNormalized);

  const existing = await store.findIdentity(profile.provider, sub);
  if (existing) return { kind: "login", userId: existing.userId, created: false };

  if (profile.provider === "apple") {
    const legacy = await store.findAppleUser(sub);
    if (legacy) {
      await store.insertIdentity({
        userId: legacy.userId,
        provider: "apple",
        providerUserId: sub,
        email: emailNormalized,
        emailVerified: verified,
      });
      return { kind: "login", userId: legacy.userId, created: false };
    }
  }

  if (verified && emailNormalized) {
    const workosUsers = await store.findWorkosUsersByEmail(emailNormalized);
    const linked: string[] = [];
    for (const candidate of workosUsers) {
      const identities = await store.fetchWorkosIdentities(candidate.workosUserId);
      if (workosIdpMatches(profile.provider, sub, identities)) linked.push(candidate.id);
    }
    if (linked.length === 1) {
      await store.insertIdentity({
        userId: linked[0],
        provider: profile.provider,
        providerUserId: sub,
        email: emailNormalized,
        emailVerified: true,
      });
      return { kind: "login", userId: linked[0], created: false };
    }
    if (linked.length > 1) return { kind: "link", userIds: linked };
  }

  if (emailNormalized && !relay) {
    const locals = await store.findUsersByEmail(emailNormalized);
    if (locals.length > 0) return { kind: "link", userIds: locals.map((row) => row.id) };
  }

  const created = await store.createUser({
    provider: profile.provider,
    email: profile.email?.trim() || null,
    emailNormalized,
    firstName: profile.firstName ?? null,
    lastName: profile.lastName ?? null,
  });
  await store.insertIdentity({
    userId: created.id,
    provider: profile.provider,
    providerUserId: sub,
    email: emailNormalized,
    emailVerified: verified,
  });
  return { kind: "login", userId: created.id, created: true };
}
